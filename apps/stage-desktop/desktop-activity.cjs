const { ChildProcess, spawn } = require('node:child_process')
const readline = require('node:readline')
const { createHash } = require('node:crypto')

const REQUEST_TIMEOUT_MS = 5000
const NATIVE_CLOCK_SKEW_MS = 16
const DEFAULT_EOF_TIMEOUT_MS = 1500
const DEFAULT_KILL_TIMEOUT_MS = 2000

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

/** Clamp small native/Node wall-clock disagreement before exposing a sample. */
function nativeCaptureTime(capturedAt, receivedAt, maxAge, sentAt = 0) {
  if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0
    || capturedAt < sentAt - NATIVE_CLOCK_SKEW_MS
    || capturedAt - receivedAt > NATIVE_CLOCK_SKEW_MS || receivedAt - capturedAt > maxAge) return
  return Math.min(Math.max(capturedAt, sentAt), receivedAt)
}

/** Exact normalized text identity; no topic inference or removal of changing numbers. */
function observationTextFingerprint(text) {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex')
}

/** Keep the native wire format out of the renderer and cap every text field. */
function normalizeKernelState(value) {
  const state = value && typeof value === 'object' ? value : {}
  const sequence = state.sequence ?? null
  if (!Number.isSafeInteger(state.capturedAt) || state.capturedAt <= 0
    || typeof state.targetHwnd !== 'string' || !/^\d+$/.test(state.targetHwnd)
    || (sequence !== null && (!Number.isSafeInteger(sequence) || sequence <= 0)))
    throw new Error('Desktop observer returned invalid snapshot metadata.')
  const focus = state.focus && typeof state.focus === 'object' ? state.focus : {}
  const text = (input, cap) => typeof input === 'string' ? input.slice(0, cap) : ''
  const list = (input, cap = 12) => Array.isArray(input) ? input.slice(0, cap) : []
  return {
    capturedAt: state.capturedAt,
    targetHwnd: state.targetHwnd,
    sequence,
    textFingerprint: observationTextFingerprint(text(focus.text, 2000)),
    idleSeconds: Number.isFinite(state.idle_s) && state.idle_s >= 0 ? state.idle_s : 0,
    focus: {
      app: text(focus.app, 120),
      title: text(focus.title, 300),
      text: text(focus.text, 2000),
    },
    ...(!Array.isArray(state.media) && { mediaUnavailable: true }),
    media: list(state.media).map(item => ({
      app: text(item?.app, 120),
      title: text(item?.title, 300),
      artist: text(item?.artist, 200),
    })),
    mic: list(state.mic).map(item => text(item, 120)).filter(Boolean),
    headphones: text(state.headphones, 200),
  }
}

const RESTART_DELAYS_MS = [500, 1000, 2000]
const STABLE_SESSION_MS = 30_000
const MAX_SAMPLE_AGE_MS = 30_000

/** @typedef {'disabled'|'starting'|'ready'|'unavailable'|'stopping'} KernelHealth */
/**
 * @typedef {{
 *   ok: boolean,
 *   status: 'not-running' | 'exited' | 'killed' | 'kill-failed' | 'timeout',
 *   via?: 'eof' | 'kill',
 *   reason?: string,
 *   pid?: number,
 *   forced: boolean,
 *   code?: number | null,
 *   signal?: NodeJS.Signals | null,
 * }} NativeStopResult
 */
/**
 * @typedef {{
 *   process: import('node:child_process').ChildProcessWithoutNullStreams,
 *   reports: import('node:readline').Interface,
 *   initialized: boolean,
 *   retiring?: string,
 *   killed: boolean,
 *   killFailed: boolean,
 *   stdinEnded: boolean,
 *   spawnFailed: boolean,
 *   exited: boolean,
 *   eofTimer?: ReturnType<typeof setTimeout>,
 *   exitPromise: Promise<{ code: number | null, signal: NodeJS.Signals | null }>,
 *   stopOperation?: Promise<NativeStopResult>,
 * }} Kernel
 */
/** @typedef {{ enabled: boolean, health: KernelHealth, reason: string, available: boolean, revision: number }} KernelStatus */

/** @param {{ executable?: string | (() => string), ownPid?: number, spawnImpl?: typeof spawn,
 * eofTimeoutMs?: number, killTimeoutMs?: number,
 * onStatus?: (status: KernelStatus) => void, diagnostic?: (record: Record<string, unknown>) => void }} [options] */
function createDesktopObserver(options = {}) {
  /** @returns {string} */
  const resolveExecutable = () => typeof options.executable === 'function'
    ? options.executable()
    : (options.executable ?? require('./desktop-resources.cjs').resolveDesktopResources().kernelExecutable)
  const spawnImpl = options.spawnImpl ?? spawn
  const ownPid = String(options.ownPid ?? process.pid)
  const defaultEofTimeoutMs = options.eofTimeoutMs ?? DEFAULT_EOF_TIMEOUT_MS
  const defaultKillTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS
  /** @type {Kernel | undefined} */
  let kernel
  let enabled = false
  let shuttingDown = false
  /** @type {KernelHealth} */
  let health = 'disabled'
  let reason = ''
  let revision = 0
  let sequence = 0
  let latest
  let retries = 0
  let readySince = 0
  let restartTimer
  /** @type {{ sequence: number, sent: boolean, resolve: (v: ReturnType<typeof normalizeKernelState>) => void, reject: (e: Error) => void, timer: NodeJS.Timeout } | undefined} */
  let waiter

  function status() {
    return { enabled, health, reason, revision, available: Boolean(latest), context: latest }
  }

  /** @param {KernelHealth} next */
  function transition(next, cause = '') {
    if (health === next && reason === cause) return
    health = next
    reason = cause
    revision++
    options.onStatus?.({ enabled, health, reason, revision, available: Boolean(latest) })
  }

  function trace(type, cause = '', durationMs = undefined) {
    options.diagnostic?.({ type, status: health, reason: cause, durationMs })
  }

  function clearReading(cause) {
    latest = undefined
    if (!waiter) return
    const pending = waiter
    waiter = undefined
    clearTimeout(pending.timer)
    pending.reject(new Error(cause))
  }

  function scheduleRestart() {
    if (shuttingDown || !enabled || kernel || restartTimer || retries >= RESTART_DELAYS_MS.length) return
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      if (!shuttingDown && enabled && !kernel) launch()
    }, RESTART_DELAYS_MS[retries++])
  }

  /** @param {Kernel} current */
  function endKernelStdin(current) {
    if (current.exited || current.killed || current.stdinEnded) return
    current.stdinEnded = true
    try {
      if (!current.process.stdin.destroyed) current.process.stdin.end()
    } catch {
      // Broken pipe during shutdown will fall back to bounded kill if needed.
    }
  }

  /** @param {Kernel} current */
  function killKernelProcess(current) {
    clearTimeout(current.eofTimer)
    current.eofTimer = undefined
    if (current.exited || current.killed) return
    current.killed = true
    try {
      const ok = current.process.kill()
      if (ok === false && !current.exited) current.killFailed = true
    } catch {
      current.killFailed = true
    }
  }

  /**
   * @param {Kernel} current
   * @param {string} cause
   * @param {boolean} [graceful]
   */
  function retire(current, cause, graceful = false) {
    if (kernel !== current || current.retiring) return
    current.retiring = cause
    current.reports.close()
    clearReading(cause)
    transition(enabled && !shuttingDown ? 'unavailable' : 'stopping', cause)
    if (graceful) {
      endKernelStdin(current)
      current.eofTimer = setTimeout(() => killKernelProcess(current), defaultEofTimeoutMs)
      current.eofTimer.unref?.()
      return
    }
    // Fault/timeout retirements terminate the broken generation immediately and wait for exit.
    killKernelProcess(current)
  }

  /** @param {Kernel} current */
  function sendReading(current) {
    if (!current.initialized || !waiter || waiter.sent) return
    waiter.sent = true
    clearTimeout(waiter.timer)
    waiter.timer = setTimeout(() => expireReading(current), REQUEST_TIMEOUT_MS)
    trace('kernel-read-sent')
    current.process.stdin.write(`${waiter.sequence}\n`, error => {
      if (error) retire(current, 'kernel-io')
    })
  }

  /** @param {Kernel} current */
  function expireReading(current) {
    trace('kernel-read-failed', current.initialized ? 'kernel-response-timeout' : 'kernel-handshake-timeout')
    retire(current, 'kernel-timeout')
  }

  function launch() {
    if (shuttingDown) return
    transition('starting')
    trace('kernel-start')
    let child
    try {
      child = spawnImpl(resolveExecutable(), [ownPid], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      transition('unavailable', 'kernel-start-failed')
      trace('kernel-exit', reason)
      scheduleRestart()
      return
    }
    const reports = readline.createInterface({ input: child.stdout })
    const isRealProcess = typeof ChildProcess === 'function' && child instanceof ChildProcess
    /** @type {(value: { code: number | null, signal: NodeJS.Signals | null }) => void} */
    let resolveExit = () => {}
    const exitPromise = new Promise(resolve => { resolveExit = resolve })
    /** @type {Kernel} */
    const current = kernel = {
      process: child,
      reports,
      initialized: false,
      killed: false,
      killFailed: false,
      stdinEnded: false,
      spawnFailed: false,
      exited: false,
      exitPromise,
    }

    reports.on('line', line => {
      if (kernel !== current || current.retiring) return
      let snapshot
      try { snapshot = normalizeKernelState(JSON.parse(line)) }
      catch { trace('kernel-packet-rejected', 'kernel-invalid-packet'); return }
      const at = Date.now()
      const age = at - snapshot.capturedAt
      const checkedTime = nativeCaptureTime(snapshot.capturedAt, at, MAX_SAMPLE_AGE_MS)
      if (checkedTime === undefined) {
        trace('kernel-packet-rejected', age < 0 ? 'kernel-packet-future' : 'kernel-packet-expired', Math.abs(age))
        return
      }
      if (snapshot.sequence === null) {
        // The native startup packet confirms its message pump can accept stdin requests.
        if (!current.initialized) trace('kernel-handshake')
        current.initialized = true
        sendReading(current)
        return
      }
      if (!waiter?.sent || snapshot.sequence !== waiter.sequence) {
        trace('kernel-packet-rejected', 'kernel-sequence-mismatch')
        return
      }
      if (checkedTime !== snapshot.capturedAt) trace('kernel-clock-adjusted', '', -age)
      snapshot.capturedAt = checkedTime
      const pending = waiter
      waiter = undefined
      clearTimeout(pending.timer)
      latest = snapshot
      const first = health !== 'ready'
      transition('ready')
      if (first) {
        readySince = at
        trace('kernel-ready')
      } else if (at - readySince >= STABLE_SESSION_MS) retries = 0
      pending.resolve(snapshot)
    })

    let recordedCode = null
    let recordedSignal = null
    let exitEventSeen = false

    const finalizeExit = (code = recordedCode, signal = recordedSignal) => {
      if (current.exited) return
      current.exited = true
      clearTimeout(current.eofTimer)
      current.eofTimer = undefined
      child.removeListener('exit', onExit)
      child.removeListener('close', onClose)
      reports.close()
      if (kernel === current) {
        const cause = current.retiring ?? 'kernel-exited'
        kernel = undefined
        clearReading(cause)
        transition(enabled && !shuttingDown ? 'unavailable' : 'disabled', enabled && !shuttingDown ? cause : '')
        trace('kernel-exit', cause)
        if (!shuttingDown) scheduleRestart()
      }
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
      // Ensure stdio pipes release promptly once the Win32 process has terminated.
      try { child.stdin?.destroy?.() } catch {}
      try { child.stdout?.destroy?.() } catch {}
    }

    function onClose(code, signal) {
      if (!exitEventSeen) {
        recordedCode = code ?? null
        recordedSignal = signal ?? null
      }
      finalizeExit(recordedCode, recordedSignal)
    }

    child.once('exit', onExit)
    child.once('close', onClose)
    child.on('error', () => {
      if (kernel !== current || current.retiring) return
      if (child.pid) retire(current, 'kernel-io')
      else {
        current.retiring = 'kernel-start-failed'
        current.spawnFailed = true
        reports.close()
        clearReading(current.retiring)
        transition(enabled && !shuttingDown ? 'unavailable' : 'stopping', current.retiring)
      }
    })
    child.stdin.on('error', () => retire(current, 'kernel-io'))
    child.stdout.on('error', () => retire(current, 'kernel-io'))
  }

  function start() {
    if (shuttingDown) return status()
    if (!enabled) {
      enabled = true
      retries = 0
      if (kernel) transition('starting')
      else launch()
    }
    return status()
  }

  function stop() {
    enabled = false
    clearTimeout(restartTimer)
    restartTimer = undefined
    if (kernel) {
      if (kernel.retiring) transition('stopping', 'disabled')
      else retire(kernel, 'disabled', true)
    } else {
      clearReading('disabled')
      transition('disabled')
    }
    return status()
  }

  /**
   * Awaitable stop for `kernel.exe`: stops accepting new tasks, blocks auto-restart,
   * prefers `stdin` EOF graceful exit, escalates to `kill()` on bounded timeout,
   * and confirms actual OS process exit before returning.
   *
   * @param {{ shutdown?: boolean, eofTimeoutMs?: number, killTimeoutMs?: number }} [stopOptions]
   * @returns {Promise<NativeStopResult>}
   */
  async function stopAsync(stopOptions = {}) {
    if (stopOptions.shutdown) shuttingDown = true
    enabled = false
    clearTimeout(restartTimer)
    restartTimer = undefined
    clearReading('disabled')

    const current = kernel
    if (!current || current.exited || (current.spawnFailed && !current.process.pid)) {
      if (current && current.spawnFailed && !current.process.pid && kernel === current) {
        kernel = undefined
      }
      transition('disabled')
      return { ok: true, status: 'not-running', forced: false }
    }

    if (!current.retiring) {
      current.retiring = 'disabled'
      current.reports.close()
      transition('stopping', 'disabled')
    } else {
      transition('stopping', 'disabled')
    }

    // Take ownership of any background graceful-stop timer so stopAsync uses deterministic bounds.
    clearTimeout(current.eofTimer)
    current.eofTimer = undefined

    if (current.stopOperation) return current.stopOperation

    const eofMs = stopOptions.eofTimeoutMs ?? defaultEofTimeoutMs
    const killMs = stopOptions.killTimeoutMs ?? defaultKillTimeoutMs
    const pid = current.process.pid

    current.stopOperation = /** @type {() => Promise<NativeStopResult>} */ (async () => {
      if (!current.killed) {
        endKernelStdin(current)
        const graceful = await waitWithTimeout(current.exitPromise, eofMs)
        if (graceful.exited) {
          return {
            ok: true,
            status: current.killed ? 'killed' : 'exited',
            via: current.killed ? 'kill' : 'eof',
            pid,
            forced: current.killed,
            code: graceful.value.code,
            signal: graceful.value.signal,
          }
        }
        killKernelProcess(current)
      }

      const terminated = await waitWithTimeout(current.exitPromise, killMs)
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
        status: current.killFailed ? 'kill-failed' : 'timeout',
        reason: current.killFailed ? 'kernel-kill-failed' : 'kernel-stop-timeout',
        pid,
        forced: true,
      }
    })().finally(() => {
      current.stopOperation = undefined
    })

    return current.stopOperation
  }

  /** @param {boolean} active */
  function setShutdownMode(active) {
    shuttingDown = Boolean(active)
    if (shuttingDown) {
      clearTimeout(restartTimer)
      restartTimer = undefined
    }
  }

  function isRunning() {
    return Boolean(kernel && !kernel.exited && !(kernel.spawnFailed && !kernel.process.pid))
  }

  function request() {
    return new Promise((resolve, reject) => {
      const current = kernel
      if (shuttingDown || !enabled || !current || current.retiring || current.process.stdin.destroyed) {
        reject(new Error(reason || (shuttingDown ? 'stopping' : 'kernel-not-running')))
        return
      }
      if (waiter) {
        reject(new Error('kernel-read-busy'))
        return
      }
      waiter = { sequence: ++sequence, sent: false, resolve, reject,
        timer: setTimeout(() => expireReading(current), REQUEST_TIMEOUT_MS) }
      sendReading(current)
    })
  }

  return { start, stop, stopAsync, setShutdownMode, isRunning, status, request }
}

module.exports = { createDesktopObserver, normalizeKernelState, observationTextFingerprint, nativeCaptureTime }
