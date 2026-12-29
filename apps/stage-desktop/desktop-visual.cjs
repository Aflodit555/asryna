const { ChildProcess, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { randomUUID } = require('node:crypto')
const { nativeCaptureTime } = require('./desktop-activity.cjs')

const MAX_IMAGE = 400_000
const GRID_BYTES = 96 * 64 * 3
const MAX_WINDOW_AGE = 3500
const DEFAULT_EOF_TIMEOUT_MS = 1500
const DEFAULT_KILL_TIMEOUT_MS = 2000
const USER_WINDOW_FAILURES = new Set(['handoff-missing', 'handoff-expired', 'window-ineligible', 'shell-target', 'window-changed', 'window-sampling-failed'])

/**
 * Races an exit promise against a bounded timeout without leaking timers.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @returns {Promise<{ exited: true, value: T } | { exited: false }>}
 */
function waitWithTimeout(promise, timeoutMs) {
  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({ exited: /** @type {const} */ (false) }), Math.max(1, timeoutMs))
  })
  return Promise.race([
    promise.then(value => ({ exited: /** @type {const} */ (true), value })),
    timeout,
  ]).finally(() => clearTimeout(timer))
}

/** @typedef {import('./desktop-activity.cjs').NativeStopResult} NativeStopResult */
/**
 * @typedef {{
 *   process: import('node:child_process').ChildProcessWithoutNullStreams,
 *   lines: import('node:readline').Interface,
 *   workerId: string,
 *   ready: boolean,
 *   retiring: boolean,
 *   killed: boolean,
 *   killFailed: boolean,
 *   stdinEnded: boolean,
 *   spawnFailed: boolean,
 *   exited: boolean,
 *   eofTimer?: ReturnType<typeof setTimeout>,
 *   exitPromise: Promise<{ code: number | null, signal: NodeJS.Signals | null }>,
 *   stopOperation?: Promise<NativeStopResult>,
 * }} VisualProcess
 */

/** @typedef {{sequence:number,targetHwnd:string,ownerPid:number,capturedAt:number,width:number,height:number,grid:string,jpeg:string,captureMs:number,gridMs:number,encodeMs:number,title:string,sourceStamp?:string,geometry?:string}} VisualFrame */
/** @typedef {{sequence:number,targetHwnd:string,ownerPid:number,capturedAt:number,title:string,sourceStamp:string,geometry:string,text:string,foreground:boolean}} WindowReading */
/** @typedef {Omit<VisualFrame, 'grid'|'jpeg'> & {jpeg:Uint8Array<ArrayBuffer>}} UserVisualFrame */
/** @typedef {WindowReading & {app:string, frame?:UserVisualFrame}} UserWindowReading */
/** @param {{ executable?: string | (() => string), spawnImpl?: typeof spawn, eofTimeoutMs?: number, killTimeoutMs?: number }} [options] */
function createDesktopVisual(options = {}) {
  /** @returns {string} */
  const resolveExecutable = () => typeof options.executable === 'function'
    ? options.executable()
    : (options.executable ?? require('./desktop-resources.cjs').resolveDesktopResources().windowCaptureExecutable)
  const spawnImpl = options.spawnImpl ?? spawn
  const defaultEofTimeoutMs = options.eofTimeoutMs ?? DEFAULT_EOF_TIMEOUT_MS
  const defaultKillTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS
  let enabled = false
  let shuttingDown = false
  let sequence = 0
  /** @type {VisualProcess | undefined} */
  let activeProc
  let observing = false
  /** @type {{proc:VisualProcess, hwnd:string, sequence:number, sentAt:number, mode:string, background:boolean, expected:string, image:boolean, requestedAt:number, resolve:(frame:any)=>void, finished:Promise<any>, timer:ReturnType<typeof setTimeout>}|undefined} */
  let pending

  function finish(frame) {
    if (!pending) return
    const job = pending; pending = undefined
    clearTimeout(job.timer)
    job.resolve(frame)
  }

  function write() {
    if (!enabled || shuttingDown || !activeProc || !activeProc.ready || activeProc.retiring || !pending || pending.sentAt || pending.proc !== activeProc) return
    pending.sentAt = Date.now()
    const { sequence, hwnd, mode, background, expected, image, requestedAt } = pending
    const scope = hwnd === '0' ? `${image ? 'image' : 'text'} ${requestedAt}` : `${background ? 'background' : 'foreground'} ${expected}`
    activeProc.process.stdin.write(`${sequence} ${hwnd} ${mode} ${scope}\n`)
  }

  /** @param {VisualProcess} proc */
  function endVisualStdin(proc) {
    if (proc.exited || proc.killed || proc.stdinEnded) return
    proc.stdinEnded = true
    try {
      if (!proc.process.stdin.destroyed) proc.process.stdin.end()
    } catch {
      // Broken pipe during shutdown will fall back to bounded kill if needed.
    }
  }

  /** @param {VisualProcess} proc */
  function killVisualProcess(proc) {
    clearTimeout(proc.eofTimer)
    proc.eofTimer = undefined
    if (proc.exited || proc.killed) return
    proc.killed = true
    try {
      const ok = proc.process.kill()
      if (ok === false && !proc.exited) proc.killFailed = true
    } catch {
      proc.killFailed = true
    }
  }

  /**
   * Retires a specific `window-capture.exe` generation without affecting any newer generation.
   * @param {VisualProcess | undefined} proc
   * @param {boolean} [graceful]
   */
  function retireProc(proc = activeProc, graceful = false) {
    if (!proc) {
      finish(undefined)
      return
    }
    if (!proc.retiring) {
      proc.retiring = true
      if (graceful) {
        endVisualStdin(proc)
        proc.eofTimer = setTimeout(() => killVisualProcess(proc), defaultEofTimeoutMs)
        proc.eofTimer.unref?.()
      } else {
        killVisualProcess(proc)
      }
    } else if (!graceful) {
      killVisualProcess(proc)
    }
    if (pending?.proc === proc) finish(undefined)
  }

  function stop(graceful = false) {
    retireProc(activeProc, graceful)
    finish(undefined)
  }

  /** @param {VisualProcess} proc */
  function expire(proc) {
    if (pending?.proc === proc && pending.hwnd === '0') finish({ timedOut: true })
    retireProc(proc, false)
  }

  function start() {
    if (!enabled || shuttingDown) return undefined
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(SystemRoot|WINDIR|TEMP|TMP|PATH|ComSpec)$/i.test(name)))
    const current = spawnImpl(resolveExecutable(), [String(process.pid)], {
      windowsHide: true, env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const isRealProcess = typeof ChildProcess === 'function' && current instanceof ChildProcess
    const lines = createInterface({ input: current.stdout })
    /** @type {(value: { code: number | null, signal: NodeJS.Signals | null }) => void} */
    let resolveExit = () => {}
    const exitPromise = new Promise(resolve => { resolveExit = resolve })
    /** @type {VisualProcess} */
    const proc = activeProc = {
      process: current,
      lines,
      workerId: randomUUID(),
      ready: false,
      retiring: false,
      killed: false,
      killFailed: false,
      stdinEnded: false,
      spawnFailed: false,
      exited: false,
      exitPromise,
    }
    current.stderr?.resume?.()
    current.stdin.on('error', () => { if (!proc.retiring) retireProc(proc, false) })
    current.on('error', () => {
      if (!current.pid) proc.spawnFailed = true
      if (!proc.retiring) retireProc(proc, false)
    })
    lines.on('line', line => {
      if (!enabled || shuttingDown || proc.retiring || activeProc !== proc) return
      if (line === 'ready') { proc.ready = true; write(); return }
      if (!pending || pending.proc !== proc) return
      try {
        if (line.length > 580_000) { retireProc(proc, false); return }
        const data = JSON.parse(line)
        if (!pending.sentAt || data.sequence !== pending.sequence) return
        const at = Date.now()
        const userRequest = pending.hwnd === '0'
        if (userRequest && USER_WINDOW_FAILURES.has(data.reason)) { finish({ reason: data.reason }); return }
        // This sequence can only be sampled after the command is sent. Use the same small clock tolerance as Kernel.
        const sentAt = userRequest ? pending.sentAt : 0
        const capturedAt = nativeCaptureTime(data.capturedAt, at, MAX_WINDOW_AGE, sentAt)
        const hwnd = data.targetHwnd
        if ((userRequest ? typeof hwnd !== 'string' || !/^[1-9]\d{0,19}$/.test(hwnd) : hwnd !== pending.hwnd)
          || !Number.isSafeInteger(data.ownerPid) || data.ownerPid <= 0 || data.ownerPid === process.pid
          || capturedAt === undefined
          || typeof data.identity !== 'string' || !/^\d+:\d+:\d+:\d+$/.test(data.identity)
          || typeof data.geometry !== 'string' || !/^\d+:\d+:\d+$/.test(data.geometry)) { finish(undefined); return }
        const sourceStamp = `${proc.workerId}/${hwnd}/${data.identity}`
        if (!userRequest && pending.expected !== '-' && pending.expected !== data.identity) { finish(undefined); return }
        const decode = value => Buffer.from(value ?? '', 'base64').toString('utf8')
        const identity = { sequence: data.sequence, targetHwnd: hwnd, ownerPid: data.ownerPid, capturedAt,
          title: decode(data.title), sourceStamp, geometry: data.geometry }
        function frameFrom(frame) {
          if (!frame || frame.sequence !== data.sequence || frame.targetHwnd !== hwnd || frame.ownerPid !== data.ownerPid
            || frame.title !== data.title) return
          const frameAt = nativeCaptureTime(frame.capturedAt, at, MAX_WINDOW_AGE, sentAt)
          if (frameAt === undefined || frameAt < capturedAt) return
          const image = typeof frame.jpeg === 'string' && Buffer.from(frame.jpeg, 'base64')
          if (!Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height)
            || frame.width < 1 || frame.width > 1600 || frame.height < 1 || frame.height > 1200
            || !image || image.length < 4 || image.length > MAX_IMAGE || image[0] !== 0xff || image[1] !== 0xd8) return
          const metadata = { ...identity, capturedAt: frameAt, width: frame.width, height: frame.height,
            captureMs: frame.captureMs, gridMs: frame.gridMs, encodeMs: frame.encodeMs }
          if (userRequest) {
            if (image[image.length - 2] !== 0xff || image[image.length - 1] !== 0xd9) return
            // IPC may clone the entire backing buffer, so copy only if the JPEG occupies a slice.
            const jpeg = image.byteOffset === 0 && image.buffer.byteLength === image.byteLength
              ? new Uint8Array(image.buffer) : new Uint8Array(image)
            return { ...metadata, jpeg }
          }
          const grid = typeof frame.grid === 'string' && Buffer.from(frame.grid, 'base64')
          if (grid && grid.length === GRID_BYTES) return { ...metadata, grid: frame.grid, jpeg: frame.jpeg }
        }
        if (userRequest) {
          finish({ ...identity, foreground: data.foreground === true, app: decode(data.app).slice(0, 120),
            text: decode(data.text).slice(0, 2000), frame: pending.image ? frameFrom(data.frame) : undefined })
          return
        }
        if (pending.mode !== 'capture') {
          finish({ ...identity, foreground: data.foreground === true, text: decode(data.text).slice(0, 2000) })
          return
        }
        finish(frameFrom(data))
      } catch { retireProc(proc, false) }
    })

    let recordedCode = null
    let recordedSignal = null
    let exitEventSeen = false

    const finalizeExit = (code = recordedCode, signal = recordedSignal) => {
      if (proc.exited) return
      proc.exited = true
      clearTimeout(proc.eofTimer)
      proc.eofTimer = undefined
      current.removeListener('exit', onExit)
      current.removeListener('close', onClose)
      lines.close()
      if (pending?.proc === proc) finish(undefined)
      if (activeProc === proc) activeProc = undefined
      resolveExit({ code: code ?? null, signal: signal ?? null })
    }

    function onExit(code, signal) {
      exitEventSeen = true
      recordedCode = code ?? null
      recordedSignal = signal ?? null
      if (!isRealProcess) {
        finalizeExit(recordedCode, recordedSignal)
        return
      }
      try { current.stdin?.destroy?.() } catch {}
      try { current.stdout?.destroy?.() } catch {}
      try { current.stderr?.destroy?.() } catch {}
    }

    function onClose(code, signal) {
      if (!exitEventSeen) {
        recordedCode = code ?? null
        recordedSignal = signal ?? null
      }
      finalizeExit(recordedCode, recordedSignal)
    }

    current.once('exit', onExit)
    current.once('close', onClose)
    return proc
  }

  function setEnabled(allowed) {
    if (shuttingDown && allowed === true) {
      enabled = false
      stop(true)
      return false
    }
    const wasEnabled = enabled
    enabled = !shuttingDown && allowed === true && process.platform === 'win32'
    if (!enabled) stop(true)
    else if (!wasEnabled && (!activeProc || activeProc.retiring)) start()
    return enabled
  }

  /**
   * Awaitable stop for `window-capture.exe`: stops accepting new tasks, blocks respawn,
   * prefers `stdin` EOF graceful exit, escalates to `kill()` on bounded timeout,
   * and confirms actual OS process exit before returning.
   *
   * @param {{ shutdown?: boolean, eofTimeoutMs?: number, killTimeoutMs?: number }} [stopOptions]
   * @returns {Promise<NativeStopResult>}
   */
  async function stopAsync(stopOptions = {}) {
    if (stopOptions.shutdown) shuttingDown = true
    enabled = false
    finish(undefined)

    const proc = activeProc
    if (!proc || proc.exited || (proc.spawnFailed && !proc.process.pid)) {
      if (proc && proc.spawnFailed && !proc.process.pid && activeProc === proc) {
        activeProc = undefined
      }
      return { ok: true, status: 'not-running', forced: false }
    }

    proc.retiring = true
    clearTimeout(proc.eofTimer)
    proc.eofTimer = undefined

    if (proc.stopOperation) return proc.stopOperation

    const eofMs = stopOptions.eofTimeoutMs ?? defaultEofTimeoutMs
    const killMs = stopOptions.killTimeoutMs ?? defaultKillTimeoutMs
    const pid = proc.process.pid

    proc.stopOperation = /** @type {() => Promise<NativeStopResult>} */ (async () => {
      if (!proc.killed) {
        endVisualStdin(proc)
        const graceful = await waitWithTimeout(proc.exitPromise, eofMs)
        if (graceful.exited) {
          return {
            ok: true,
            status: proc.killed ? 'killed' : 'exited',
            via: proc.killed ? 'kill' : 'eof',
            pid,
            forced: proc.killed,
            code: graceful.value.code,
            signal: graceful.value.signal,
          }
        }
        killVisualProcess(proc)
      }

      const terminated = await waitWithTimeout(proc.exitPromise, killMs)
      if (terminated.exited) {
        return {
          ok: true,
          status: 'killed',
          via: 'kill',
          pid,
          forced: true,
          code: terminated.value.code,
          signal: terminated.value.signal,
        }
      }

      return {
        ok: false,
        status: proc.killFailed ? 'kill-failed' : 'timeout',
        reason: proc.killFailed ? 'visual-kill-failed' : 'visual-stop-timeout',
        pid,
        forced: true,
      }
    })().finally(() => {
      proc.stopOperation = undefined
    })

    return proc.stopOperation
  }

  /** @param {boolean} active */
  function setShutdownMode(active) {
    shuttingDown = Boolean(active)
    if (shuttingDown) {
      enabled = false
      finish(undefined)
    }
  }

  function isRunning() {
    return Boolean(activeProc && !activeProc.exited && !(activeProc.spawnFailed && !activeProc.process.pid))
  }

  /** @returns {Promise<VisualFrame|undefined>} */
  async function capture(hwnd, sourceStamp = '', background = false) {
    return request(hwnd, 'capture', sourceStamp, background)
  }

  async function request(hwnd, mode, sourceStamp = '', background = false, image = false, requestedAt = 0) {
    const userRequest = hwnd === '0' && (mode === 'page' || mode === 'window')
    if (!enabled || shuttingDown || pending || (!userRequest && (observing || !/^[1-9]\d{0,19}$/.test(hwnd)))) return
    let proc = activeProc
    if (!proc || proc.retiring) proc = start()
    if (!proc || proc.retiring) return
    const expectedPrefix = `${proc.workerId}/${hwnd}/`
    if (sourceStamp && !sourceStamp.startsWith(expectedPrefix)) return
    const expected = sourceStamp ? sourceStamp.slice(expectedPrefix.length) : '-'
    if (expected !== '-' && !/^\d+:\d+:\d+:\d+$/.test(expected)) return
    let settle
    const finished = new Promise(resolve => { settle = resolve })
    pending = { proc, hwnd, sequence: ++sequence, sentAt: 0, resolve: settle, finished, mode, expected, background, image, requestedAt,
      timer: setTimeout(() => expire(proc), proc.ready ? (userRequest ? 2200 : background ? 750 : 1200) : 4500) }
    write()
    return finished
  }

  return { setEnabled, stopAsync, setShutdownMode, isRunning, capture,
    /** @returns {Promise<UserWindowReading|{timedOut: true}|{reason: string}|undefined>} */
    async observe(page, image) {
      if (!enabled || shuttingDown || observing) return
      const requestedAt = Date.now()
      observing = true
      try {
        if (pending) await pending.finished
        if (!enabled || shuttingDown) return
        return await request('0', page ? 'page' : 'window', '', false, image, requestedAt)
      } finally { observing = false }
    },
    /** @returns {Promise<WindowReading|undefined>} */
    async identify(hwnd, sourceStamp = '', background = false, includeText = false) {
      // Foreground identity gets the next turn after the one physical capture already in progress.
      if (pending) await pending.finished
      if (!enabled || shuttingDown) return
      return request(hwnd, includeText ? 'identity-text' : 'identity', sourceStamp, background)
    },
    /** @returns {Promise<WindowReading|undefined>} */
    readWindow: (hwnd, sourceStamp) => request(hwnd, 'uia', sourceStamp, true),
  }
}

module.exports = { createDesktopVisual, MAX_WINDOW_AGE }
