const assert = require('node:assert/strict')
const { spawn, execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { promisify } = require('node:util')
const vm = require('node:vm')

const {
  configureDefaultProfile,
  resolveProfileLayout,
  inspectProfileDirectory,
  commitInitializedProfile,
  lockEntries,
  isKnownLockEntry,
  readProfileContentEntries,
  directoryEntryCount,
  initReceiptFile,
  retiredFile,
  FORMAL_PROFILE_NAME,
  DEV_PROFILE_DIRNAME,
} = require('./desktop-profile.cjs')
const { createDesktopObserver } = require('./desktop-activity.cjs')
const { createDesktopVisual } = require('./desktop-visual.cjs')
const { copyTreeSync, resolveDesktopResources } = require('./desktop-resources.cjs')
const { createNoteFormationService } = require('./note-formation.cjs')
const { createNoteV2Store } = require('./memory-database/store.cjs')
const { databasePath, authority } = require('./memory-authority.cjs')
const { version: agreementVersion } = require('./desktop-awareness-policy.json')
const transfer = require('../../scripts/unify-memory-profile.cjs')

const execFileAsync = promisify(execFile)
const workerResources = process.env.AISLING_MEMORY_DB_P0_TEST_RESOURCES
const root = require('../../scripts/validation.cjs').fixtureRoot('stage4-a1-tests')
fs.mkdirSync(root, { recursive: true })

function makeTempDir(prefix = 'case-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(root, prefix)))
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function makeFakeApp(initialPaths) {
  const paths = {
    home: initialPaths.home ?? makeTempDir('home-'),
    temp: initialPaths.temp ?? os.tmpdir(),
    ...initialPaths,
  }
  return {
    isPackaged: Boolean(initialPaths.isPackaged),
    paths,
    requestSingleInstanceLock: initialPaths.requestSingleInstanceLock ?? (() => true),
    getPath: name => paths[name],
    setPath: (name, value) => { paths[name] = value },
  }
}

function createUnifiedFixture(appDataDir) {
  const work = makeTempDir('unified-src-')
  const source = path.join(work, 'dev')
  const legacyBase = path.join(appDataDir, '@aisling', 'stage-desktop')
  const target = `${legacyBase}-note-v2`
  const run = path.join(work, 'run')
  for (const d of [source, legacyBase, run]) fs.mkdirSync(d, { recursive: true })
  const session = { id: 's-legacy-a1', messages: [{ role: 'user', content: '我习惯使用深色主题进行夜间阅读。' }] }
  const cfg = {
    consciousness: { providerType: 'openai-compatible', baseUrl: 'https://example.invalid/v1', apiKey: '', model: 'mock', temperature: 1 },
    memory: { enabled: true, obsidianMirror: { enabled: false, vault: '' } },
  }
  const storePayload = JSON.stringify({
    'aisling.conversations.v1': JSON.stringify({ sessions: [session] }),
    'aisling.config.v1': JSON.stringify(cfg),
  })
  fs.writeFileSync(path.join(source, 'aisling-store.json'), storePayload)
  fs.writeFileSync(path.join(legacyBase, 'aisling-store.json'), storePayload)
  fs.writeFileSync(path.join(source, 'memory-authority'), authority)
  fs.writeFileSync(path.join(source, 'note-formation-jobs.v1.json'), JSON.stringify({ version: 1, progress: {}, batches: [] }))
  fs.writeFileSync(path.join(source, 'memory-erasure.v1.json'), JSON.stringify({ version: 2, pending: [], blocked: { sources: [], sessions: [] } }))
  fs.mkdirSync(path.join(source, 'memory-note-v2'), { recursive: true })
  fs.writeFileSync(path.join(source, 'memory-note-v2', 'note-v2.lbdb'), 'placeholder-db')
  fs.writeFileSync(path.join(legacyBase, 'aisling-reflections.v1.json'), JSON.stringify({
    version: 1,
    reflections: [],
    batches: [],
    progress: [],
  }))
  const plan = transfer.backup({ source, legacy: legacyBase, target, run })
  transfer.save(path.join(run, 'verified.json'), {
    id: plan.id,
    manifest: plan.manifest,
    startup: true,
    restore: true,
    database: { Note: { rows: 1 } },
  })
  transfer.publish(plan)
  return { target, plan }
}

// ============================================================================
// Group 1: A1.1 Profile Selection & Lock-Entry Consistency
// ============================================================================

test('[A1.1 Profile] lock-only directories never trigger false dual-memory-profiles-detected, keep lock files intact, and enforce single-instance lock', () => {
  const base = makeTempDir('a1-1-locks-')
  const appData = path.join(base, 'Roaming')
  const localAppData = path.join(base, 'Local')
  fs.mkdirSync(appData, { recursive: true })
  fs.mkdirSync(localAppData, { recursive: true })

  const { target: legacyTarget, plan } = createUnifiedFixture(appData)
  const formalTarget = path.join(appData, FORMAL_PROFILE_NAME)
  fs.mkdirSync(formalTarget, { recursive: true })

  // Populate formal Asryna dir exclusively with all 4 known Chromium/Electron lock files
  for (const name of lockEntries) {
    fs.writeFileSync(path.join(formalTarget, name), `lock-token-${name}`)
    assert.equal(isKnownLockEntry(formalTarget, name), true)
  }
  assert.deepEqual(readProfileContentEntries(formalTarget), [])
  assert.equal(directoryEntryCount(formalTarget), 0)

  // 1) Legacy user with lock-only %APPDATA%\Asryna MUST seamlessly select legacy without dual-profile error!
  const legacyApp = makeFakeApp({ isPackaged: true, appData, userData: formalTarget })
  const legacyCtx = configureDefaultProfile(legacyApp, {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  }, true)
  assert.equal(legacyCtx.source, 'legacy')
  assert.equal(legacyCtx.profile, legacyTarget)
  assert.equal(legacyCtx.status, 'unified')
  assert.equal(legacyCtx.receipt.id, plan.id)

  // Lock files in formalTarget MUST NOT be deleted or modified
  for (const name of lockEntries) {
    assert.equal(fs.readFileSync(path.join(formalTarget, name), 'utf8'), `lock-token-${name}`)
  }

  // 2) Dev-mode `detectedUserProfiles` ignores lock-only directories while reporting real user profiles
  const repoRoot = makeTempDir('a1-1-repo-')
  const devCtx = configureDefaultProfile(makeFakeApp({
    isPackaged: false,
    appData,
    userData: formalTarget,
  }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: false,
    repoRoot,
    platform: 'win32',
  })
  assert.equal(devCtx.scope, 'dev')
  assert.equal(devCtx.profile, path.join(repoRoot, '.local', DEV_PROFILE_DIRNAME))
  assert.deepEqual(devCtx.detectedUserProfiles, [legacyTarget])

  // 3) Inverse: Legacy directory has ONLY lockfile, Formal directory is empty (or lock-only) -> selects formal fresh!
  const base2 = makeTempDir('a1-1-inverse-')
  const appData2 = path.join(base2, 'Roaming')
  const localAppData2 = path.join(base2, 'Local')
  const lockOnlyLegacy = path.join(appData2, '@aisling', 'stage-desktop-note-v2')
  const lockOnlyFormal = path.join(appData2, FORMAL_PROFILE_NAME)
  fs.mkdirSync(lockOnlyLegacy, { recursive: true })
  fs.mkdirSync(lockOnlyFormal, { recursive: true })
  fs.writeFileSync(path.join(lockOnlyLegacy, 'lockfile'), 'legacy-lock')
  fs.writeFileSync(path.join(lockOnlyFormal, 'lockfile'), 'formal-lock')

  // Single-instance lock rejection still blocks before seeding any files!
  const blockedApp = makeFakeApp({
    isPackaged: true,
    appData: appData2,
    userData: lockOnlyFormal,
    requestSingleInstanceLock: () => false,
  })
  assert.throws(() => configureDefaultProfile(blockedApp, {
    env: { LOCALAPPDATA: localAppData2 },
    isPackaged: true,
    platform: 'win32',
  }, true), /already in use/)
  assert.deepEqual(fs.readdirSync(lockOnlyFormal), ['lockfile'])

  // Once lock is granted, formal is initialized cleanly while keeping lockfile intact
  const freshApp = makeFakeApp({
    isPackaged: true,
    appData: appData2,
    userData: lockOnlyFormal,
    requestSingleInstanceLock: () => true,
  })
  const freshCtx = configureDefaultProfile(freshApp, {
    env: { LOCALAPPDATA: localAppData2 },
    isPackaged: true,
    platform: 'win32',
  }, true)
  assert.equal(freshCtx.source, 'formal')
  assert.equal(freshCtx.profile, lockOnlyFormal)
  assert.equal(freshCtx.status, 'initializing')
  assert.equal(fs.readFileSync(path.join(lockOnlyFormal, 'lockfile'), 'utf8'), 'formal-lock')
  assert.equal(fs.readFileSync(path.join(lockOnlyLegacy, 'lockfile'), 'utf8'), 'legacy-lock')
})

test('[A1.1 Profile] true dual profiles, unknown files, directories named like lockfiles, retired profiles, and initializing profiles fail closed', () => {
  const base = makeTempDir('a1-1-guards-')
  const appData = path.join(base, 'Roaming')
  const localAppData = path.join(base, 'Local')
  fs.mkdirSync(appData, { recursive: true })
  fs.mkdirSync(localAppData, { recursive: true })

  const { target: legacyTarget } = createUnifiedFixture(appData)
  const formalTarget = path.join(appData, FORMAL_PROFILE_NAME)
  fs.mkdirSync(formalTarget, { recursive: true })
  fs.writeFileSync(path.join(formalTarget, 'lockfile'), 'valid-lock')

  // 1) Unknown stray file alongside lockfile triggers dual-memory-profiles-detected when legacy also exists
  fs.writeFileSync(path.join(formalTarget, 'unknown-user-data.json'), '{"important":true}')
  const legacySnap = transfer.inventory(legacyTarget)
  const formalSnap = transfer.inventory(formalTarget)
  assert.throws(() => configureDefaultProfile(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  }), error => error.message === 'dual-memory-profiles-detected'
    && error.legacyPath === legacyTarget
    && error.formalPath === formalTarget)
  transfer.same(legacyTarget, legacySnap)
  transfer.same(formalTarget, formalSnap)

  // 2) Directory masquerading as `lockfile/` is NOT treated as a lock artifact
  const masqueradeDir = makeTempDir('masquerade-')
  fs.mkdirSync(path.join(masqueradeDir, 'lockfile'))
  assert.equal(isKnownLockEntry(masqueradeDir, 'lockfile'), false)
  assert.equal(directoryEntryCount(masqueradeDir), 1)
  assert.throws(() => inspectProfileDirectory(masqueradeDir, { scope: 'user', source: 'formal' }), /corrupt-memory-profile/)

  // Also inside an `initializing` profile, a directory named `lockfile/` is rejected
  const initWithDirLock = makeTempDir('init-dir-lock-')
  configureDefaultProfile(makeFakeApp({ isPackaged: true }), {
    env: { AISLING_DEV_PROFILE: initWithDirLock },
  })
  fs.mkdirSync(path.join(initWithDirLock, 'lockfile'))
  assert.throws(
    () => inspectProfileDirectory(initWithDirLock, { scope: 'user', source: 'formal' }),
    /invalid-initialized-memory-profile/,
  )

  // 3) Retired profile semantics with lock files present
  fs.unlinkSync(path.join(formalTarget, 'unknown-user-data.json'))
  // Legacy retired + Formal only has lockfile -> retired-memory-profile (same as empty formal)
  fs.writeFileSync(path.join(legacyTarget, retiredFile), '{"retiredAt":1}')
  assert.throws(() => resolveProfileLayout(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  }), /retired-memory-profile/)

  // Legacy retired + Formal initialized -> selects Formal cleanly
  const seedDir = makeTempDir('seed-formal-')
  configureDefaultProfile(makeFakeApp({ isPackaged: true }), { env: { AISLING_DEV_PROFILE: seedDir } })
  fs.mkdirSync(path.dirname(databasePath(seedDir)), { recursive: true })
  fs.writeFileSync(databasePath(seedDir), 'db-bytes')
  commitInitializedProfile(seedDir)
  for (const name of fs.readdirSync(seedDir)) {
    copyTreeSync(path.join(seedDir, name), path.join(formalTarget, name))
  }
  const selectedFormal = configureDefaultProfile(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  })
  assert.equal(selectedFormal.source, 'formal')
  assert.equal(selectedFormal.status, 'initialized')

  // Both retired -> retired-memory-profile
  fs.writeFileSync(path.join(formalTarget, retiredFile), '{"retiredAt":2}')
  assert.throws(() => configureDefaultProfile(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  }), /retired-memory-profile/)

  // Legacy active + Formal retired (with lockfile) -> selects Legacy cleanly
  fs.unlinkSync(path.join(legacyTarget, retiredFile))
  const selectedLegacy = configureDefaultProfile(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  })
  assert.equal(selectedLegacy.source, 'legacy')
  assert.equal(selectedLegacy.status, 'unified')
})

// ============================================================================
// Group 2: A1.2 Native Child Process Awaitable Shutdown (Mock & Real Windows)
// ============================================================================

function makeMockNativeChild({ mode = 'eof', pid = 4242 } = {}) {
  const child = new EventEmitter()
  child.pid = pid
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kills = 0
  child.stdinEnds = 0
  const origEnd = child.stdin.end.bind(child.stdin)
  child.stdin.end = (...args) => {
    child.stdinEnds++
    const res = origEnd(...args)
    if (mode === 'eof') {
      setImmediate(() => {
        child.emit('exit', 0, null)
        child.emit('close', 0, null)
      })
    }
    return res
  }
  child.kill = () => {
    child.kills++
    if (mode === 'kill-throws') throw new Error('Access denied')
    if (mode === 'kill-false') return false
    if (mode === 'hang-eof-exit-on-kill') {
      setImmediate(() => {
        child.emit('exit', null, 'SIGTERM')
        child.emit('close', null, 'SIGTERM')
      })
    }
    return true
  }
  return child
}

test('[A1.2 Mock] desktopObserver and desktopVisual stopAsync cover idle, EOF, timeout->kill, unkillable timeout, no-restart, concurrency, and generation isolation', async () => {
  // 1) Idle (not-running) returns immediately without spawning or waiting
  let observerSpawns = 0
  const idleObserver = createDesktopObserver({ spawnImpl: () => { observerSpawns++; throw new Error('must not spawn') } })
  assert.deepEqual(await idleObserver.stopAsync({ shutdown: true }), { ok: true, status: 'not-running', forced: false })
  assert.equal(observerSpawns, 0)
  assert.equal(idleObserver.isRunning(), false)
  // Shutdown mode blocks new start()
  assert.equal(idleObserver.start().enabled, false)
  idleObserver.setShutdownMode(false)

  let visualSpawns = 0
  const idleVisual = createDesktopVisual({ spawnImpl: () => { visualSpawns++; throw new Error('must not spawn') } })
  assert.deepEqual(await idleVisual.stopAsync({ shutdown: true }), { ok: true, status: 'not-running', forced: false })
  assert.equal(visualSpawns, 0)
  assert.equal(idleVisual.setEnabled(true), false)
  idleVisual.setShutdownMode(false)

  // 2) Graceful stdin EOF exit + concurrent idempotent stopAsync calls (zero kills!)
  let obsChild = makeMockNativeChild({ mode: 'eof', pid: 5001 })
  const eofObserver = createDesktopObserver({ spawnImpl: () => obsChild, eofTimeoutMs: 500, killTimeoutMs: 500 })
  eofObserver.start()
  assert.equal(eofObserver.isRunning(), true)
  const [obsRes1, obsRes2] = await Promise.all([
    eofObserver.stopAsync({ shutdown: true }),
    eofObserver.stopAsync({ shutdown: true }),
  ])
  assert.deepEqual(obsRes1, obsRes2)
  assert.equal(obsRes1.ok, true)
  assert.equal(obsRes1.status, 'exited')
  assert.equal(obsRes1.via, 'eof')
  assert.equal(obsRes1.forced, false)
  assert.equal(obsChild.stdinEnds, 1)
  assert.equal(obsChild.kills, 0)
  assert.equal(eofObserver.isRunning(), false)

  let visChild = makeMockNativeChild({ mode: 'eof', pid: 5002 })
  const eofVisual = createDesktopVisual({ spawnImpl: () => visChild, eofTimeoutMs: 500, killTimeoutMs: 500 })
  if (process.platform === 'win32') {
    eofVisual.setEnabled(true)
    visChild.stdout.write('ready\n')
    const [visRes1, visRes2] = await Promise.all([
      eofVisual.stopAsync({ shutdown: true }),
      eofVisual.stopAsync({ shutdown: true }),
    ])
    assert.deepEqual(visRes1, visRes2)
    assert.equal(visRes1.ok, true)
    assert.equal(visRes1.status, 'exited')
    assert.equal(visRes1.via, 'eof')
    assert.equal(visRes1.forced, false)
    assert.equal(visChild.stdinEnds, 1)
    assert.equal(visChild.kills, 0)
  }

  // 3) Hung on stdin EOF -> bounded timeout escalates to kill() -> confirms exit
  const hungEofObsChild = makeMockNativeChild({ mode: 'hang-eof-exit-on-kill', pid: 6001 })
  const killFallbackObserver = createDesktopObserver({ spawnImpl: () => hungEofObsChild })
  killFallbackObserver.start()
  const killedObs = await killFallbackObserver.stopAsync({ shutdown: true, eofTimeoutMs: 40, killTimeoutMs: 300 })
  assert.equal(killedObs.ok, true)
  assert.equal(killedObs.status, 'killed')
  assert.equal(killedObs.via, 'kill')
  assert.equal(killedObs.forced, true)
  assert.equal(hungEofObsChild.stdinEnds, 1)
  assert.equal(hungEofObsChild.kills, 1)

  if (process.platform === 'win32') {
    const hungEofVisChild = makeMockNativeChild({ mode: 'hang-eof-exit-on-kill', pid: 6002 })
    const killFallbackVisual = createDesktopVisual({ spawnImpl: () => hungEofVisChild })
    killFallbackVisual.setEnabled(true)
    const killedVis = await killFallbackVisual.stopAsync({ shutdown: true, eofTimeoutMs: 40, killTimeoutMs: 300 })
    assert.equal(killedVis.ok, true)
    assert.equal(killedVis.status, 'killed')
    assert.equal(killedVis.via, 'kill')
    assert.equal(killedVis.forced, true)
    assert.equal(hungEofVisChild.kills, 1)
  }

  // 4) Unkillable zombie process -> bounded killTimeoutMs returns explicit `{ ok: false, status: 'timeout' }`
  const zombieObsChild = makeMockNativeChild({ mode: 'hang-forever', pid: 7001 })
  const zombieObserver = createDesktopObserver({ spawnImpl: () => zombieObsChild })
  zombieObserver.start()
  const zombieRes = await zombieObserver.stopAsync({ shutdown: true, eofTimeoutMs: 30, killTimeoutMs: 40 })
  assert.deepEqual(zombieRes, {
    ok: false,
    status: 'timeout',
    reason: 'kernel-stop-timeout',
    pid: 7001,
    forced: true,
  })
  assert.equal(zombieObsChild.kills, 1, 'must never issue duplicate kill() calls')
  zombieObsChild.emit('exit', 1, null)

  // Kill failure (`kill()` returns false or throws) reports `kill-failed`
  const killFailChild = makeMockNativeChild({ mode: 'kill-throws', pid: 7002 })
  const killFailObserver = createDesktopObserver({ spawnImpl: () => killFailChild })
  killFailObserver.start()
  const killFailRes = await killFailObserver.stopAsync({ shutdown: true, eofTimeoutMs: 25, killTimeoutMs: 35 })
  assert.deepEqual(killFailRes, {
    ok: false,
    status: 'kill-failed',
    reason: 'kernel-kill-failed',
    pid: 7002,
    forced: true,
  })
  killFailChild.emit('exit', 1, null)

  // 5) Shutdown cancels scheduled auto-restart timer and old-generation exit never clobbers new generation
  const genChildren = []
  const restartObserver = createDesktopObserver({
    spawnImpl: () => {
      const c = makeMockNativeChild({ mode: 'hang-forever', pid: 8000 + genChildren.length })
      genChildren.push(c)
      return c
    },
  })
  restartObserver.start()
  assert.equal(genChildren.length, 1)
  // Crash generation 1 to schedule 500ms backoff restart timer
  genChildren[0].emit('exit', 1, null)
  // Immediately enter shutdown before 500ms elapses
  const stopDuringBackoff = await restartObserver.stopAsync({ shutdown: true })
  assert.equal(stopDuringBackoff.ok, true)
  assert.equal(stopDuringBackoff.status, 'not-running')
  await new Promise(r => setTimeout(r, 550))
  assert.equal(genChildren.length, 1, 'auto-restart timer must be cancelled during shutdown')

  if (process.platform === 'win32') {
    const visGens = []
    const genVisual = createDesktopVisual({
      spawnImpl: () => {
        const c = makeMockNativeChild({ mode: 'hang-forever', pid: 9000 + visGens.length })
        visGens.push(c)
        return c
      },
    })
    genVisual.setEnabled(true)
    assert.equal(visGens.length, 1)
    // Disable (retiring gen 0), then immediately re-enable (spawning gen 1) before gen 0 closes
    genVisual.setEnabled(false)
    genVisual.setEnabled(true)
    assert.equal(visGens.length, 2)
    // Late exit of gen 0 must NOT clear gen 1!
    visGens[0].emit('close', 0, null)
    assert.equal(genVisual.isRunning(), true)
    visGens[1].emit('close', 0, null)
    assert.equal(genVisual.isRunning(), false)
  }
})

test('[A1.2 Real Windows Process] real kernel.exe, real window-capture.exe, and real unresponsive Windows process confirm OS exit via EOF or kill fallback', {
  skip: process.platform !== 'win32' && 'Windows native child process test',
  timeout: 30_000,
}, async () => {
  const res = resolveDesktopResources({ isPackaged: false })
  assert(fs.existsSync(res.kernelExecutable), `Expected compiled kernel.exe at ${res.kernelExecutable}`)
  assert(fs.existsSync(res.windowCaptureExecutable), `Expected compiled window-capture.exe at ${res.windowCaptureExecutable}`)

  // 1) Real `kernel.exe`: startup handshake, live sample request, and clean `stdin` EOF exit (code 0, 0 kills)
  const realObserver = createDesktopObserver({
    executable: res.kernelExecutable,
    eofTimeoutMs: 3000,
    killTimeoutMs: 3000,
  })
  realObserver.start()
  const sample = await realObserver.request()
  assert.equal(sample.sequence, 1)
  assert(realObserver.isRunning())
  const kernelStop = await realObserver.stopAsync({ shutdown: true })
  assert.equal(kernelStop.ok, true)
  assert.equal(kernelStop.status, 'exited')
  assert.equal(kernelStop.via, 'eof')
  assert.equal(kernelStop.forced, false)
  assert.equal(kernelStop.code, 0)
  assert(Number.isInteger(kernelStop.pid) && kernelStop.pid > 0)
  assert.equal(isPidAlive(kernelStop.pid), false, 'Real kernel.exe PID must be terminated at OS level')

  // 2) Real `window-capture.exe`: startup ready, live observe request, and clean `stdin` EOF exit (code 0, 0 kills)
  const realVisual = createDesktopVisual({
    executable: res.windowCaptureExecutable,
    eofTimeoutMs: 3000,
    killTimeoutMs: 3000,
  })
  assert.equal(realVisual.setEnabled(true), true)
  // Issue one real non-image window observation request so `window-capture.exe` completes handshake & command loop
  await realVisual.observe(false, false)
  assert(realVisual.isRunning())
  const visualStop = await realVisual.stopAsync({ shutdown: true })
  assert.equal(visualStop.ok, true)
  assert.equal(visualStop.status, 'exited')
  assert.equal(visualStop.via, 'eof')
  assert.equal(visualStop.forced, false)
  assert.equal(visualStop.code, 0)
  assert(Number.isInteger(visualStop.pid) && visualStop.pid > 0)
  assert.equal(isPidAlive(visualStop.pid), false, 'Real window-capture.exe PID must be terminated at OS level')

  // 3) Real hung Windows OS process ignoring stdin EOF -> escalates to TerminateProcess and confirms OS exit!
  const spawnHungNode = () => spawn(
    process.execPath,
    ['-e', 'process.stdin.resume(); process.stdin.on("end", () => {}); setInterval(() => {}, 10000); process.stdout.write("ready\\n")'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  )

  const hungObserver = createDesktopObserver({ spawnImpl: spawnHungNode })
  hungObserver.start()
  // Give the real OS process a moment to initialize its event loop
  await new Promise(r => setTimeout(r, 120))
  const hungObsResult = await hungObserver.stopAsync({ shutdown: true, eofTimeoutMs: 150, killTimeoutMs: 3000 })
  assert.equal(hungObsResult.ok, true)
  assert.equal(hungObsResult.status, 'killed')
  assert.equal(hungObsResult.via, 'kill')
  assert.equal(hungObsResult.forced, true)
  assert(Number.isInteger(hungObsResult.pid) && hungObsResult.pid > 0)
  assert.equal(isPidAlive(hungObsResult.pid), false, 'Hung Windows child process must be dead after fallback kill')
})

// ============================================================================
// Group 3: A1.3 Unified Shutdown Coordinator (Mock VM + Real Worker + Real Electron)
// ============================================================================

function createDesktopAppHarness(overrides = {}) {
  const listeners = new Map()
  const handles = new Map()
  const startupEvents = []
  let quitCalls = 0
  let observerRunning = false
  let observerEnabled = false
  let observerShutdown = false
  let visualRunning = false
  let visualShutdown = false
  let memoryClosingCalls = 0
  let memoryUpdateCalls = 0
  let memoryResumeCalls = 0

  const awarenessConfig = {
    enabled: true,
    visualEnabled: true,
    cooldownSeconds: 30,
    jevApiKey: '',
    consent: {
      agreed: true,
      version: agreementVersion,
      acceptedAt: Date.now() - 1000,
      recipient: '',
    },
  }

  const mainFrame = { url: 'http://localhost:5174' }
  const contents = {
    id: 1,
    mainFrame,
    isDestroyed: () => false,
    send() {},
    close() {},
    focus() {},
    setWindowOpenHandler() {},
    on() {},
    once() {},
    loadURL: async () => {},
    executeJavaScript: async () => ({ desktop: 'object', readDesktopContext: 'function' }),
  }
  const fakeWindow = {
    contentView: { addChildView() {}, removeChildView() {} },
    isDestroyed: () => false,
    isMinimized: () => false,
    isMaximized: () => false,
    getContentSize: () => [1120, 720],
    setMenu() {},
    setAppDetails() {},
    on() {},
    center() {},
    show() {},
    focus() {},
    close() {},
  }
  const image = { resize: () => image }
  const electron = {
    app: {
      isPackaged: false,
      whenReady: async () => {},
      on: (name, fn) => listeners.set(name, fn),
      requestSingleInstanceLock: () => true,
      hasSingleInstanceLock: () => true,
      quit: () => { quitCalls++ },
      getPath: () => path.resolve(root, 'synthetic-app-userdata'),
      getAppPath: () => __dirname,
      getVersion: () => '0.4.3',
    },
    Tray: class { setToolTip() {} on() {} destroy() {} },
    Menu: { buildFromTemplate: () => ({ popup() {} }) },
    dialog: { showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: true }) },
    shell: { openExternal: async () => {} },
    nativeImage: { createFromPath: () => image },
    nativeTheme: { shouldUseDarkColors: false },
    screen: { on() {}, getAllDisplays: () => [], getDisplayNearestPoint: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    BaseWindow: class { constructor() { return fakeWindow } },
    WebContentsView: class {
      webContents = contents
      setBackgroundColor() {}
      getBounds() { return { x: 0, y: 0, width: 1120, height: 720 } }
      setBounds() {}
    },
    ipcMain: {
      handle: (name, fn) => handles.set(name, fn),
      on: (name, fn) => listeners.set(name, fn),
    },
  }

  const mod = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'desktop-app.cjs'), 'utf8'), {
    module: mod,
    __dirname,
    process: { env: {}, platform: 'win32', pid: 123, ppid: 100, cwd: () => __dirname, uptime: () => 1 },
    URL,
    AbortController,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    require: name => {
      if (name === 'electron') return electron
      if (name === 'node:fs') return { existsSync: () => false, mkdirSync() {} }
      if (name === './desktop-protocol.cjs') return {
        buildStageUrl: () => 'aisling://stage/',
        isBuiltRendererAvailable: () => false,
        registerStageScheme() {},
        registerStageProtocol() {},
      }
      if (name === './desktop-store.cjs') return {
        registerStorageIpc() {},
        configureMemoryLifecycle() {},
        migrateStoredConfig: () => false,
        readStoredLanguage: () => 'zh-CN',
        readDesktopData: () => ({}),
        writeDesktopData() {},
        readStoredConfig: () => ({
          desktopAwareness: awarenessConfig,
          memory: { enabled: true },
        }),
        updateStoredConfig() {},
      }
      if (name === './memory-authority.cjs') return { canStartNoteV2: () => true, readMigration: () => undefined }
      if (name === './desktop-activity.cjs') return {
        ...require('./desktop-activity.cjs'),
        createDesktopObserver: ({ onStatus }) => ({
          status: () => ({ enabled: observerEnabled, health: observerEnabled ? 'ready' : 'disabled', reason: '', revision: 1, available: observerEnabled }),
          isRunning: () => observerRunning,
          setShutdownMode: active => { observerShutdown = active },
          start: () => {
            if (observerShutdown) return { enabled: false, health: 'disabled', reason: '', revision: 1, available: false }
            observerEnabled = true
            observerRunning = true
            const st = { enabled: true, health: 'starting', reason: '', revision: 1, available: false }
            onStatus?.(st)
            return st
          },
          stop: () => {
            observerEnabled = false
            const st = { enabled: false, health: 'disabled', reason: '', revision: 1, available: false }
            onStatus?.(st)
            return st
          },
          stopAsync: async opts => {
            if (opts?.shutdown) observerShutdown = true
            observerEnabled = false
            if (overrides.onObserverStop) {
              const res = await overrides.onObserverStop(opts)
              if (res.ok) observerRunning = false
              return res
            }
            observerRunning = false
            return { ok: true, status: 'exited', via: 'eof', pid: 1111, forced: false, code: 0, signal: null }
          },
          request: async () => ({ capturedAt: Date.now(), targetHwnd: '10', sequence: 1, idleSeconds: 0, focus: { app: 'Code', title: 'Doc', text: 'Hi' }, textFingerprint: 'a'.repeat(64), media: [], mic: [], headphones: '' }),
        }),
      }
      if (name === './desktop-visual.cjs') return {
        MAX_WINDOW_AGE: 3500,
        createDesktopVisual: () => ({
          isRunning: () => visualRunning,
          setShutdownMode: active => { visualShutdown = active },
          setEnabled: allowed => {
            if (visualShutdown && allowed) return false
            visualRunning = Boolean(allowed)
            return visualRunning
          },
          stopAsync: async opts => {
            if (opts?.shutdown) visualShutdown = true
            if (overrides.onVisualStop) {
              const res = await overrides.onVisualStop(opts)
              if (res.ok) visualRunning = false
              return res
            }
            visualRunning = false
            return { ok: true, status: 'exited', via: 'eof', pid: 2222, forced: false, code: 0, signal: null }
          },
          identify: async () => ({ foreground: true, title: 'Doc', sourceStamp: 's/10/1', geometry: '96:800:600' }),
        }),
      }
      if (name === './note-formation.cjs') return {
        createNoteFormationService: () => ({
          privacy: {},
          recover: async () => {},
          configureMirror: async () => ({ enabled: false, vault: '', running: false, error: '' }),
          mirrorStatus: async () => ({ enabled: false, vault: '', running: false, error: '' }),
          recallSnapshot: async () => ({ reason: 'ready', version: 'v1', notes: [] }),
          next: async () => overrides.nextJob ? overrides.nextJob() : null,
          fail: async (...args) => overrides.onFailJob?.(...args),
          observationAuthorizationChanged() {},
          resetObservation() {},
          acceptObservation() {},
          close: async () => {
            memoryClosingCalls++
            if (overrides.onMemoryClose) return overrides.onMemoryClose()
          },
          shutdownForUpdate: async () => {
            memoryUpdateCalls++
            if (overrides.onMemoryShutdownForUpdate) return overrides.onMemoryShutdownForUpdate()
            return { ok: true, status: 'closed', hadWorker: true, exit: { code: 0, signal: null } }
          },
          resume: async () => {
            memoryResumeCalls++
            if (overrides.onMemoryResume) return overrides.onMemoryResume()
          },
        }),
      }
      return require(name)
    },
  })

  return {
    api: mod.exports,
    listeners,
    handles,
    startupEvents,
    event: { sender: contents, senderFrame: mainFrame },
    startupDiagnostic: (ev, detail) => startupEvents.push({ event: ev, ...detail }),
    state: () => ({
      quitCalls,
      observerRunning,
      observerEnabled,
      observerShutdown,
      visualRunning,
      visualShutdown,
      memoryClosingCalls,
      memoryUpdateCalls,
      memoryResumeCalls,
    }),
  }
}

test('[A1.3 Mock] update shutdown failure blocks install and restores services; concurrent requests deduplicate; normal quit always releases', async () => {
  // 1) Native observer stop timeout blocks update install BEFORE closing Memory, and restores live state!
  let failObserverOnce = true
  const h1 = createDesktopAppHarness({
    onObserverStop: async () => {
      if (failObserverOnce) {
        return { ok: false, status: 'timeout', reason: 'kernel-stop-timeout', pid: 1111, forced: true }
      }
      return { ok: true, status: 'exited', via: 'eof', pid: 1111, forced: false, code: 0, signal: null }
    },
  })
  await h1.api.startDesktop({ show: false, stageUrl: 'http://localhost:5174', startupDiagnostic: h1.startupDiagnostic })
  await h1.handles.get('aisling:desktop-awareness:set')(h1.event, true)
  assert.equal(h1.state().observerEnabled, true)

  const blockedByKernel = await h1.api.prepareForUpdateInstall()
  assert.equal(blockedByKernel.ok, false)
  assert.equal(blockedByKernel.stage, 'desktop-observer')
  assert.equal(blockedByKernel.reason, 'kernel-stop-timeout')
  assert.equal(h1.state().memoryUpdateCalls, 0, 'must not close Memory when native stop already failed')
  assert.equal(h1.state().observerShutdown, false, 'shutdown gate must be released after failed update prep')
  assert.equal(h1.state().visualShutdown, false)
  // Recall IPC remains fully usable (not half-closed!)
  assert.equal((await h1.handles.get('aisling:note-recall:snapshot')(h1.event)).reason, 'ready')

  // Now allow observer stop, and test Memory Worker close timeout -> blocks install AND resumes BOTH Memory and Awareness!
  failObserverOnce = false
  let failMemoryOnce = true
  const cancelledJobs = []
  const h2 = createDesktopAppHarness({
    nextJob: () => ({ id: 'batch-in-flight', attempt: 1, sessionId: 's1', refs: [] }),
    onFailJob: (id, attempt, reason) => { cancelledJobs.push({ id, attempt, reason }) },
    onMemoryShutdownForUpdate: async () => {
      if (failMemoryOnce) {
        return { ok: false, reason: 'worker-close-timeout', code: 'request-timeout' }
      }
      return { ok: true, status: 'closed', hadWorker: true, exit: { code: 0, signal: null } }
    },
  })
  await h2.api.startDesktop({ show: false, stageUrl: 'http://localhost:5174', startupDiagnostic: h2.startupDiagnostic })
  await h2.handles.get('aisling:desktop-awareness:set')(h2.event, true)
  // Check out an in-flight Note Formation job in Renderer
  const job = await h2.handles.get('aisling:note-formation:next')(h2.event, true)
  assert.equal(job.id, 'batch-in-flight')

  const blockedByMemory = await h2.api.prepareForUpdateInstall()
  assert.equal(blockedByMemory.ok, false)
  assert.equal(blockedByMemory.stage, 'memory')
  assert.equal(blockedByMemory.reason, 'worker-close-timeout')
  assert.equal(blockedByMemory.runtimeRestored, true)
  assert.deepEqual(cancelledJobs, [{ id: 'batch-in-flight', attempt: 1, reason: 'cancelled' }])
  assert.equal(h2.state().memoryResumeCalls, 1, 'must automatically resume NoteFormation after failed update prep')
  assert.equal(h2.state().observerEnabled, true, 'must restore Desktop Awareness after failed update prep')
  assert.equal(h2.state().visualRunning, true, 'must restore Desktop Visual permission after failed update prep')
  assert.equal((await h2.handles.get('aisling:note-recall:snapshot')(h2.event)).reason, 'ready')

  // Retry update preparation once transient failure clears: concurrent calls share one single-flight execution!
  failMemoryOnce = false
  const [okA, okB] = await Promise.all([
    h2.api.prepareForUpdateInstall(),
    h2.api.prepareForUpdateInstall(),
  ])
  assert.deepEqual(okA, okB)
  assert.equal(okA.ok, true)
  assert.equal(okA.stage, 'ready-for-install')
  assert.equal(h2.state().memoryUpdateCalls, 2, 'concurrent calls must execute shutdownForUpdate only once')

  // Subsequent `before-quit` (as triggered by `autoUpdater.quitAndInstall()`) does NOT call preventDefault!
  let prevented = false
  h2.listeners.get('before-quit')({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, false, 'prepared update must release before-quit immediately without re-deferring')

  // 2) Normal exit (`before-quit`) even when Worker close rejects still releases quit and calls app.quit()
  const h3 = createDesktopAppHarness({
    onMemoryClose: async () => {
      const err = Object.assign(new Error('timeout'), { code: 'shutdown-timeout' })
      throw err
    },
  })
  await h3.api.startDesktop({ show: false, stageUrl: 'http://localhost:5174', startupDiagnostic: h3.startupDiagnostic })
  let deferredOnce = false
  h3.listeners.get('before-quit')({ preventDefault: () => { deferredOnce = true } })
  assert.equal(deferredOnce, true)
  // Wait for async normal shutdown to complete and invoke app.quit()
  for (let i = 0; i < 30 && h3.state().quitCalls === 0; i++) {
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(h3.state().quitCalls, 1)
  assert(h3.startupEvents.some(e => e.event === 'close-failed' && e.code === 'shutdown-timeout'))
  let deferredTwice = false
  h3.listeners.get('before-quit')({ preventDefault: () => { deferredTwice = true } })
  assert.equal(deferredTwice, false, 'second before-quit after normal shutdown timeout fallback must let Electron exit')
})

test('[A1.3 Real Memory Worker] shutdownForUpdate settles pending writes/mirror, detects hung Worker close timeout, and recovers cleanly via resume()', {
  skip: !workerResources && 'Prepared Worker required',
  timeout: 120_000,
}, async t => {
  const caseDir = makeTempDir('a1-3-real-worker-')
  const appData = path.join(caseDir, 'Roaming')
  const localAppData = path.join(caseDir, 'Local')
  const vaultDir = path.join(caseDir, 'ObsidianVault')
  const isolatedWorker = path.join(caseDir, 'worker-copy')
  fs.mkdirSync(appData, { recursive: true })
  fs.mkdirSync(localAppData, { recursive: true })
  fs.mkdirSync(vaultDir, { recursive: true })
  copyTreeSync(workerResources, isolatedWorker, { disallowSymlinks: true })

  // Wrap isolated worker copy so presence of `hang-on-close.flag` simulates a hung database `store.close()` in real `node.exe`
  const hangFlag = path.join(caseDir, 'hang-on-close.flag')
  const workerEntry = path.join(isolatedWorker, 'worker.cjs')
  fs.renameSync(workerEntry, path.join(isolatedWorker, 'worker-real.cjs'))
  fs.writeFileSync(workerEntry, [
    "const fs = require('node:fs')",
    "const adapter = require('./adapter.cjs')",
    `const flag = ${JSON.stringify(hangFlag)}`,
    'const origOpen = adapter.openLadybug',
    'adapter.openLadybug = (...args) => {',
    '  const store = origOpen(...args)',
    '  const origClose = store.close.bind(store)',
    '  store.close = async () => {',
    '    if (fs.existsSync(flag)) await new Promise(() => {})',
    '    return origClose()',
    '  }',
    '  return store',
    '}',
    "require('./worker-real.cjs')",
  ].join('\n'))

  const fakeApp = makeFakeApp({ isPackaged: true, appData, userData: path.join(appData, 'Asryna') })
  const ctx = configureDefaultProfile(fakeApp, { env: { LOCALAPPDATA: localAppData }, isPackaged: true, platform: 'win32' })
  const storeFile = path.join(ctx.profile, 'aisling-store.json')
  const session = {
    id: 'conv-update-settle',
    messages: [
      { role: 'user', content: '我正在为 Stage 4-A1 验证更新前数据库安全收尾。', createdAt: Date.now() },
      { role: 'user', content: '更新准备失败后记忆服务必须能无缝恢复。', createdAt: Date.now() + 10 },
    ],
  }
  const initData = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
  initData['aisling.conversations.v1'] = JSON.stringify({ sessions: [session] })
  fs.writeFileSync(storeFile, JSON.stringify(initData))

  const readData = () => JSON.parse(fs.readFileSync(storeFile, 'utf8'))
  const writeData = next => fs.writeFileSync(storeFile, JSON.stringify(next))
  const workerEvents = []
  const service = createNoteFormationService({
    profile: ctx.profile,
    resources: isolatedWorker,
    readData,
    writeData,
    consent: () => true,
    autonomous: true,
    authorize: () => true,
    workerDiagnostic: (ev, detail) => workerEvents.push({ ...detail, event: ev }),
  })

  t.after(async () => {
    if (fs.existsSync(hangFlag)) fs.unlinkSync(hangFlag)
    await service.close().catch(() => {})
  })

  await service.recover()
  commitInitializedProfile(ctx.profile)
  const mirror = await service.configureMirror({ enabled: true, vault: vaultDir })
  assert.equal(mirror.running, true)

  // Queue and submit Note 1 (leaving it in `status: 'settling'` right before shutdownForUpdate!)
  await service.delivered(session.id, [0])
  await service.flush(session.id)
  const job1 = await service.next(false)
  assert(job1)
  await service.prepare(job1.id, job1.attempt, [])
  await service.submit(job1.id, job1.attempt, JSON.stringify({
    items: [{
      action: 'ADD',
      target: null,
      reason: '更新前待结算写入测试',
      draft: {
        subject: 'S1',
        content: session.messages[0].content,
        kind: 'project-state',
        basis: 'direct',
        eventTime: null,
        tags: ['Stage4'],
        sources: [{ label: 'E1', quote: session.messages[0].content }],
      },
    }],
  }))

  // 1) Inject real Worker hang on `close` -> `shutdownForUpdate()` MUST return `{ ok: false, reason: 'worker-close-timeout' }`!
  const firstPid = workerEvents.filter(e => e.event === 'worker-ready').at(-1)?.pid
  assert(Number.isInteger(firstPid) && isPidAlive(firstPid))
  fs.writeFileSync(hangFlag, 'hang')

  const failedUpdateClose = await service.shutdownForUpdate()
  assert.equal(failedUpdateClose.ok, false)
  assert.equal(failedUpdateClose.reason, 'worker-close-timeout')
  assert.equal(failedUpdateClose.code, 'request-timeout')
  assert.equal(isPidAlive(firstPid), false, 'Timed-out Worker process is killed after timeout')

  // 2) Clear fault flag and call `service.resume()` -> service MUST recover, reopen Worker + Obsidian mirror, and read & write Notes!
  fs.unlinkSync(hangFlag)
  await service.resume()
  const secondPid = workerEvents.filter(e => e.event === 'worker-ready').at(-1)?.pid
  assert(Number.isInteger(secondPid) && secondPid !== firstPid && isPidAlive(secondPid))

  const snapAfterResume = await service.recallSnapshot()
  assert.equal(snapAfterResume.reason, 'ready')
  assert.equal(snapAfterResume.notes.length, 1, 'Settling batch submitted before failed close must be durably committed!')
  assert.equal(snapAfterResume.notes[0].note.content, session.messages[0].content)

  // Write a second Note after resume() to prove full read/write capability is intact
  await service.delivered(session.id, [1])
  await service.flush(session.id)
  const job2 = await service.next(false)
  assert(job2)
  await service.prepare(job2.id, job2.attempt, [])
  await service.submit(job2.id, job2.attempt, JSON.stringify({
    items: [{
      action: 'ADD',
      target: null,
      reason: '恢复后继续写入测试',
      draft: {
        subject: 'S1',
        content: session.messages[1].content,
        kind: 'fact',
        basis: 'direct',
        eventTime: null,
        tags: ['恢复验证'],
        sources: [{ label: 'E1', quote: session.messages[1].content }],
      },
    }],
  }))

  // 3) Clean `shutdownForUpdate()` -> settles job2, stops Obsidian mirror, closes LadybugDB, exits Worker with code 0!
  const cleanUpdateClose = await service.shutdownForUpdate()
  assert.equal(cleanUpdateClose.ok, true)
  assert.equal(cleanUpdateClose.status, 'closed')
  assert.equal(cleanUpdateClose.hadWorker, true)
  assert.equal(cleanUpdateClose.exit?.code, 0)
  assert.equal(isPidAlive(secondPid), false, 'Worker PID must be exited after clean shutdownForUpdate')

  // Verify Obsidian mirror directory received projected Markdown notes and DB lock is 100% released
  const mirrorFiles = fs.readdirSync(path.join(vaultDir, 'Aisling Memory')).filter(f => f.endsWith('.md'))
  assert(mirrorFiles.length >= 1, 'Obsidian mirror must have synced before shutdown')

  const verifyStore = createNoteV2Store(
    async () => ({
      node: path.join(isolatedWorker, 'runtime', 'node.exe'),
      entry: workerEntry,
      file: databasePath(ctx.profile),
    }),
    () => {},
    { readData, isSubjectConfirmed: s => s === 'profile-user' },
  )
  try {
    await verifyStore.open()
    const heads = await verifyStore.listRecallHeads()
    assert.equal(heads.notes.length, 2, 'Both Notes must be persisted and lock-free for immediate reopen')
  } finally {
    await verifyStore.close()
  }
})

test('[A1.4 Real Electron End-to-End] isolated Electron startup, normal idle exit, active Desktop Awareness exit, and update-prepare cancel+commit flow leave zero orphan PIDs', {
  skip: (!workerResources || process.platform !== 'win32') && 'Windows real Electron + Prepared Worker required',
  timeout: 180_000,
}, async () => {
  const electronBin = require('electron')
  const smokeScript = path.join(__dirname, 'stage4-a1-lifecycle-smoke.cjs')
  const baseEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(AISLING_|ELECTRON_RUN_AS_NODE$|TYPESAFE_API_KEY$)/i.test(name)),
  )

  async function runElectronSmoke(mode) {
    const dir = makeTempDir(`electron-${mode}-`)
    const appData = path.join(dir, 'Roaming')
    const localCache = path.join(dir, 'LocalCache')
    fs.mkdirSync(appData, { recursive: true })
    fs.mkdirSync(localCache, { recursive: true })

    const { stdout, stderr } = await execFileAsync(
      electronBin,
      [smokeScript, mode, appData, localCache, workerResources],
      { env: baseEnv, windowsHide: true, timeout: 60_000 },
    )
    const markerLine = stdout.split(/\r?\n/).find(line => line.startsWith('STAGE4_A1_SMOKE:'))
    assert(markerLine, `Missing smoke marker for ${mode}:\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`)
    const payload = JSON.parse(markerLine.slice('STAGE4_A1_SMOKE:'.length))
    return { payload, appData, localCache }
  }

  // 1) Normal startup & exit without native child processes
  const idleRun = await runElectronSmoke('normal-idle')
  assert.equal(isPidAlive(idleRun.payload.workerPid), false, 'Worker PID must exit on normal Electron quit')

  // 2) Normal exit while Desktop Awareness (`kernel.exe` + `window-capture.exe`) is actively running
  const activeRun = await runElectronSmoke('normal-awareness-active')
  assert.equal(isPidAlive(activeRun.payload.workerPid), false, 'Worker PID must exit when quitting with active awareness')
  assert(activeRun.payload.nativeChildren.length >= 2)
  for (const child of activeRun.payload.nativeChildren) {
    assert.equal(isPidAlive(child.pid), false, `Native child ${child.name} (${child.pid}) must be exited after normal quit`)
  }

  // 3) Full update-prepare -> idempotent duplicate call -> cancel/resume recovery -> final update-prepare -> quit
  const updateRun = await runElectronSmoke('update-prepare-flow')
  assert.equal(isPidAlive(updateRun.payload.firstWorkerPid), false)
  assert.equal(isPidAlive(updateRun.payload.reopenedWorkerPid), false)
  assert.equal(isPidAlive(updateRun.payload.firstKernelPid), false)
  assert.equal(isPidAlive(updateRun.payload.firstVisualPid), false)
  assert.equal(isPidAlive(updateRun.payload.reopenedKernelPid), false)
  assert.equal(updateRun.payload.observerVia, 'eof')
  assert(['eof', 'not-running'].includes(updateRun.payload.visualVia))
})
