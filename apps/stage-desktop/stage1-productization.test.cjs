const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const {
  configureDefaultProfile,
  resolveProfileLayout,
  inspectProfileDirectory,
  commitInitializedProfile,
  readInitializedProfile,
  readUnifiedProfile,
  initReceiptFile,
  retiredFile,
  maintenanceFile,
  FORMAL_PROFILE_NAME,
  DEV_PROFILE_DIRNAME,
  DEV_CACHE_DIRNAME,
} = require('./desktop-profile.cjs')
const { copyTreeSync, isInsideAsar, resolveDesktopResources, stageProductionLayout } = require('./desktop-resources.cjs')
const { createNoteFormationService } = require('./note-formation.cjs')
const { databasePath, authority } = require('./memory-authority.cjs')
const transfer = require('../../scripts/unify-memory-profile.cjs')

const workerResources = process.env.AISLING_MEMORY_DB_P0_TEST_RESOURCES
const root = require('../../scripts/validation.cjs').fixtureRoot('stage1-productization-tests')
fs.mkdirSync(root, { recursive: true })

function makeTempDir(prefix = 'case-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(root, prefix)))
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
  const session = { id: 's-legacy', messages: [{ role: 'user', content: '我每天早上都会喝手冲咖啡。' }] }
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

function setTreeReadOnly(dir, readOnly) {
  const mode = readOnly ? 0o444 : 0o666
  const dirMode = readOnly ? 0o555 : 0o777
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!readOnly) fs.chmodSync(full, dirMode)
      setTreeReadOnly(full, readOnly)
      if (readOnly) fs.chmodSync(full, dirMode)
    } else {
      fs.chmodSync(full, mode)
    }
  }
  fs.chmodSync(dir, dirMode)
}

test('Scenario 1 & 5: fresh empty Profile initializes via two-phase Worker commit and recovers from mid-init Worker failure', {
  skip: !workerResources && 'Prepared Worker required',
  timeout: 90_000,
}, async () => {
  const base = makeTempDir('s1-s5-')
  const appData = path.join(base, 'AppData', 'Roaming')
  const localAppData = path.join(base, 'AppData', 'Local')
  fs.mkdirSync(appData, { recursive: true })
  fs.mkdirSync(localAppData, { recursive: true })

  // Electron with productName="Asryna" initially points userData at %APPDATA%\Asryna
  const app1 = makeFakeApp({
    isPackaged: true,
    appData,
    userData: path.join(appData, 'Asryna'),
  })
  const env = { LOCALAPPDATA: localAppData }

  const ctx1 = configureDefaultProfile(app1, { env, isPackaged: true, platform: 'win32' })
  const expectedFormal = path.join(appData, FORMAL_PROFILE_NAME)
  assert.equal(ctx1.scope, 'user')
  assert.equal(ctx1.source, 'formal')
  assert.equal(ctx1.profile, expectedFormal)
  assert.equal(ctx1.status, 'initializing')
  assert.equal(ctx1.requireUnifiedProfile, false)

  // Before Worker runs, receipt MUST stay in `initializing` (never prematurely marked committed!)
  const preReceipt = readInitializedProfile(expectedFormal)
  assert.equal(preReceipt.phase, 'initializing')
  assert(!fs.existsSync(databasePath(expectedFormal)))
  assert(!fs.existsSync(path.join(expectedFormal, 'legacy-profile-archive')))

  // Simulate mid-initialization failure: Worker missing -> must fail and keep `phase === 'initializing'`
  const missingWorkerDir = path.join(base, 'missing-worker')
  const readData = () => JSON.parse(fs.readFileSync(path.join(expectedFormal, 'aisling-store.json'), 'utf8'))
  const writeData = next => fs.writeFileSync(path.join(expectedFormal, 'aisling-store.json'), JSON.stringify(next))
  const brokenService = createNoteFormationService({
    profile: expectedFormal,
    resources: missingWorkerDir,
    readData,
    writeData,
    consent: () => false,
  })
  await assert.rejects(() => brokenService.recover())
  await brokenService.close()
  assert.throws(() => commitInitializedProfile(expectedFormal), /profile-initialization-failed/)
  assert.equal(readInitializedProfile(expectedFormal).phase, 'initializing')

  // Simulate partial file interruption (e.g. note-formation-jobs.v1.json missing during initializing)
  fs.unlinkSync(path.join(expectedFormal, 'note-formation-jobs.v1.json'))

  // Restart with valid Worker: resumes `initializing` idempotently, preserves receipt ID, creates Note v2 DB, and commits!
  const app2 = makeFakeApp({
    isPackaged: true,
    appData,
    userData: path.join(appData, 'Asryna'),
  })
  const ctx2 = configureDefaultProfile(app2, { env, isPackaged: true, platform: 'win32' })
  assert.equal(ctx2.status, 'initializing')
  assert.equal(ctx2.receipt.id, preReceipt.id)
  assert(fs.existsSync(path.join(expectedFormal, 'note-formation-jobs.v1.json')))

  const workingService = createNoteFormationService({
    profile: expectedFormal,
    resources: workerResources,
    readData,
    writeData,
    consent: () => false,
    recallConsent: () => true,
  })
  try {
    await workingService.recover()
    const committed = commitInitializedProfile(expectedFormal)
    assert.equal(committed.phase, 'committed')
    assert.equal(committed.id, preReceipt.id)
    assert(fs.statSync(databasePath(expectedFormal)).size > 0)
    const snap = await workingService.recallSnapshot()
    assert.equal(snap.reason, 'ready')
    assert.deepEqual(snap.notes, [])
  } finally {
    await workingService.close()
  }

  // Third launch recognizes it as an already-committed `initialized` profile
  const inspected = inspectProfileDirectory(expectedFormal, { scope: 'user', source: 'formal' })
  assert.equal(inspected.status, 'initialized')
  assert.equal(inspected.receipt.phase, 'committed')
})

test('Scenario 2 & 3: legacy @aisling/stage-desktop-note-v2 continuity (even with empty Asryna dir) and dual-profile conflict protection', () => {
  const base = makeTempDir('s2-s3-')
  const appData = path.join(base, 'Roaming')
  const localAppData = path.join(base, 'Local')
  fs.mkdirSync(appData, { recursive: true })
  fs.mkdirSync(localAppData, { recursive: true })

  const { target: legacyTarget, plan } = createUnifiedFixture(appData)
  const formalTarget = path.join(appData, 'Asryna')

  // Even when Electron with productName="Asryna" pre-creates an empty %APPDATA%\Asryna folder before main.cjs runs,
  // legacy @aisling/stage-desktop-note-v2 MUST still be selected seamlessly!
  fs.mkdirSync(formalTarget, { recursive: true })
  const app = makeFakeApp({ isPackaged: true, appData, userData: formalTarget })
  const ctx = configureDefaultProfile(app, { env: { LOCALAPPDATA: localAppData }, isPackaged: true, platform: 'win32' })
  assert.equal(ctx.source, 'legacy')
  assert.equal(ctx.profile, legacyTarget)
  assert.equal(ctx.status, 'unified')
  assert.equal(ctx.requireUnifiedProfile, true)
  assert.equal(readUnifiedProfile(ctx.profile).id, plan.id)

  // Scenario 3: If BOTH legacy and formal profiles contain non-retired user data, fail closed without modifying either!
  const appInit = makeFakeApp({ isPackaged: true, appData: makeTempDir('tmp-roaming-'), userData: '' })
  appInit.paths.userData = path.join(appInit.paths.appData, 'Asryna')
  configureDefaultProfile(appInit, { env: { LOCALAPPDATA: localAppData }, isPackaged: true, platform: 'win32' })
  for (const name of fs.readdirSync(appInit.paths.userData)) {
    copyTreeSync(path.join(appInit.paths.userData, name), path.join(formalTarget, name))
  }

  const legacyBefore = transfer.inventory(legacyTarget)
  const formalBefore = transfer.inventory(formalTarget)
  assert.throws(
    () => configureDefaultProfile(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
      env: { LOCALAPPDATA: localAppData },
      isPackaged: true,
      platform: 'win32',
    }),
    error => error.message === 'dual-memory-profiles-detected'
      && error.legacyPath === legacyTarget
      && error.formalPath === formalTarget,
  )
  // Verify NEITHER profile was modified, merged, or hidden
  transfer.same(legacyTarget, legacyBefore)
  transfer.same(formalTarget, formalBefore)

  // If the legacy profile is explicitly retired with `memory-profile-retired.v1.json`, formal profile is chosen cleanly
  fs.writeFileSync(path.join(legacyTarget, retiredFile), JSON.stringify({ retiredAt: Date.now() }))
  const afterRetire = configureDefaultProfile(makeFakeApp({ isPackaged: true, appData, userData: formalTarget }), {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: true,
    platform: 'win32',
  })
  assert.equal(afterRetire.source, 'formal')
  assert.equal(afterRetire.profile, formalTarget)
})

test('Scenario 4: non-empty corrupt or unrecognized Profile directories fail closed and are never overwritten', () => {
  const base = makeTempDir('s4-')

  // 4a: Non-empty directory with unknown stray file
  const strayDir = path.join(base, 'stray')
  fs.mkdirSync(strayDir)
  fs.writeFileSync(path.join(strayDir, 'unexpected-user-note.txt'), 'keep me safe')
  assert.throws(() => configureDefaultProfile(makeFakeApp({ isPackaged: true }), {
    env: { AISLING_DEV_PROFILE: strayDir },
  }), /corrupt-memory-profile/)
  assert.equal(fs.readFileSync(path.join(strayDir, 'unexpected-user-note.txt'), 'utf8'), 'keep me safe')
  assert(!fs.existsSync(path.join(strayDir, initReceiptFile)))
  assert(!fs.existsSync(path.join(strayDir, 'memory-authority')))

  // 4b: Committed initialized profile whose note-v2.lbdb was deleted or truncated to 0 bytes
  const committedMissingDb = path.join(base, 'committed-missing-db')
  const app = makeFakeApp({ isPackaged: true })
  configureDefaultProfile(app, { env: { AISLING_DEV_PROFILE: (() => { fs.mkdirSync(committedMissingDb); return committedMissingDb })() } })
  fs.mkdirSync(path.dirname(databasePath(committedMissingDb)), { recursive: true })
  fs.writeFileSync(databasePath(committedMissingDb), 'non-empty-placeholder')
  commitInitializedProfile(committedMissingDb)
  fs.unlinkSync(databasePath(committedMissingDb))
  assert.throws(
    () => inspectProfileDirectory(committedMissingDb, { scope: 'user', source: 'formal' }),
    /invalid-initialized-memory-profile/,
  )
  assert(!fs.existsSync(databasePath(committedMissingDb)))

  // 4c: Corrupted JSON in aisling-store.json on a committed profile
  fs.writeFileSync(databasePath(committedMissingDb), 'non-empty-placeholder')
  fs.writeFileSync(path.join(committedMissingDb, 'aisling-store.json'), '{corrupted-json')
  assert.throws(
    () => inspectProfileDirectory(committedMissingDb, { scope: 'user', source: 'formal' }),
    /invalid-initialized-memory-profile/,
  )
  assert.equal(fs.readFileSync(path.join(committedMissingDb, 'aisling-store.json'), 'utf8'), '{corrupted-json')

  // 4d: Unmarked legacy store without authority
  const unmarkedLegacy = path.join(base, 'unmarked-legacy')
  fs.mkdirSync(unmarkedLegacy)
  fs.writeFileSync(path.join(unmarkedLegacy, 'aisling-store.json'), '{}')
  assert.throws(
    () => inspectProfileDirectory(unmarkedLegacy, { scope: 'user', source: 'formal' }),
    /legacy-memory-profile-cannot-use-v2/,
  )
  assert(!fs.existsSync(path.join(unmarkedLegacy, 'memory-authority')))
})

test('Scenario 6: dev and formal profiles are isolated, retired .local/desktop-dev-profile is untouched, and sessionData/logs are decoupled', () => {
  const repoRoot = makeTempDir('s6-repo-')
  const appData = makeTempDir('s6-appdata-')
  const localAppData = makeTempDir('s6-localappdata-')

  // Simulate P2-sealed `.local/desktop-dev-profile` on developer machine
  const retiredOldDev = path.join(repoRoot, '.local', 'desktop-dev-profile')
  fs.mkdirSync(retiredOldDev, { recursive: true })
  fs.writeFileSync(path.join(retiredOldDev, retiredFile), '{"retired":true}')

  // Simulate existing formal user profile in %APPDATA%
  const { target: legacyUserDir } = createUnifiedFixture(appData)
  const beforeUserInventory = transfer.inventory(legacyUserDir)

  // Unpackaged development startup (`isPackaged: false`) uses `.local/asryna-dev-profile` and `.local/asryna-dev-cache`
  const devApp = makeFakeApp({
    isPackaged: false,
    appData,
    userData: path.join(appData, '@aisling', 'stage-desktop'),
  })
  const devCtx = configureDefaultProfile(devApp, {
    env: { LOCALAPPDATA: localAppData },
    isPackaged: false,
    repoRoot,
    platform: 'win32',
  })

  assert.equal(devCtx.scope, 'dev')
  assert.equal(devCtx.profile, path.join(repoRoot, '.local', DEV_PROFILE_DIRNAME))
  assert.equal(devCtx.sessionData, path.join(repoRoot, '.local', DEV_CACHE_DIRNAME, 'session-data'))
  assert.equal(devCtx.logs, path.join(repoRoot, '.local', DEV_CACHE_DIRNAME, 'logs'))
  assert.deepEqual(devCtx.detectedUserProfiles, [legacyUserDir])
  // Retired P2 directory and formal user profile remain 100% untouched
  assert.deepEqual(fs.readdirSync(retiredOldDev), [retiredFile])
  transfer.same(legacyUserDir, beforeUserInventory)

  // Opting into `AISLING_PROFILE_SCOPE=user` in dev mode targets the user's real profile with decoupled LocalAppData cache/logs
  const userScopeApp = makeFakeApp({
    isPackaged: false,
    appData,
    userData: path.join(appData, '@aisling', 'stage-desktop'),
  })
  const userCtx = configureDefaultProfile(userScopeApp, {
    env: { LOCALAPPDATA: localAppData, AISLING_PROFILE_SCOPE: 'user' },
    isPackaged: false,
    repoRoot,
    platform: 'win32',
  })
  assert.equal(userCtx.scope, 'user')
  assert.equal(userCtx.profile, legacyUserDir)
  assert.equal(userCtx.sessionData, path.join(localAppData, 'Asryna', 'SessionData', 'legacy-note-v2'))
  assert.equal(userCtx.logs, path.join(localAppData, 'Asryna', 'Logs'))

  // Cross-platform macOS path layout check (no Windows drive paths leaked)
  const macLayout = resolveProfileLayout(makeFakeApp({
    isPackaged: true,
    home: '/Users/alice',
    appData: appData,
    userData: path.join(appData, 'Asryna'),
  }), { env: {}, isPackaged: true, platform: 'darwin' })
  assert(macLayout.sessionData.includes(path.join('Library', 'Caches', 'Asryna')))
  assert(macLayout.logs.includes(path.join('Library', 'Logs', 'Asryna')))
})

test('Scenario 10 & 11: packaged resource closure, .asar external-process guard, and read-only Chinese+space install directory execution', {
  skip: !workerResources && 'Prepared Worker required',
  timeout: 120_000,
}, async () => {
  // 10a: `.asar` guard never passes virtual archive paths to external OS processes or Windows Shell setAppDetails
  assert.equal(isInsideAsar('C:\\Program Files\\Asryna\\resources\\app.asar\\window-capture.cs'), true)
  assert.equal(isInsideAsar('C:\\Program Files\\Asryna\\resources\\app.asar.unpacked\\window-capture.cs'), false)
  const asarRes = resolveDesktopResources({
    isPackaged: true,
    appRoot: 'C:\\Program Files\\Asryna\\resources\\app.asar',
    resourcesPath: 'C:\\Program Files\\Asryna\\resources',
    env: {},
  })
  assert.equal(isInsideAsar(asarRes.kernelExecutable), false)
  assert.equal(isInsideAsar(asarRes.windowCaptureExecutable), false)
  assert.equal(isInsideAsar(asarRes.workerResourcesDir), false)
  assert.equal(asarRes.shellWindowsIconPath, undefined)
  assert(!asarRes.stageDistDir.includes('stage-web'))

  // 10b & 11: Stage a standalone production directory with spaces and Chinese characters, mark it READ-ONLY,
  // and execute full fresh Profile initialization + LadybugDB Note write/read in a Chinese+space userData path!
  const sandboxRoot = makeTempDir('s10-s11-')
  const installDir = path.join(sandboxRoot, 'Asryna 正式安装 只读目录')
  const userRoaming = path.join(sandboxRoot, '用户数据 Roaming 空格')
  const userLocal = path.join(sandboxRoot, '本地缓存 Local 空格')
  fs.mkdirSync(userRoaming, { recursive: true })
  fs.mkdirSync(userLocal, { recursive: true })

  // Create synthetic built stage-dist if dist wasn't prebuilt, or reuse built dist
  const realStageDist = path.resolve(__dirname, '..', 'stage-web', 'dist')
  let stageDistSource = realStageDist
  if (!fs.existsSync(path.join(realStageDist, 'index.html'))) {
    stageDistSource = path.join(sandboxRoot, 'synthetic-dist')
    fs.mkdirSync(stageDistSource, { recursive: true })
    fs.writeFileSync(path.join(stageDistSource, 'index.html'), '<!doctype html><title>Asryna</title>')
  }

  const staged = stageProductionLayout({
    targetDir: installDir,
    stageDistSource,
    workerResourcesSource: workerResources,
    ...(process.env.ASRYNA_TEST_NATIVE && {
      kernelSource: path.join(process.env.ASRYNA_TEST_NATIVE, 'kernel.exe'),
      captureSource: path.join(process.env.ASRYNA_TEST_NATIVE, 'window-capture.exe'),
    }),
  })

  // Verify standalone dependency closure inside staged app (ws, relay, stage-dist, worker, assets, native)
  assert(fs.existsSync(path.join(staged.appDir, 'stage-dist', 'index.html')))
  assert(fs.existsSync(path.join(staged.appDir, 'relay', 'alibaba-tts.cjs')))
  assert(fs.existsSync(path.join(staged.appDir, 'node_modules', 'ws', 'package.json')))
  assert(fs.existsSync(path.join(staged.resourcesDir, 'assets', 'desktop-mode.ico')))
  assert(fs.existsSync(path.join(staged.resourcesDir, 'native', 'window-capture.exe')))
  assert(fs.existsSync(path.join(staged.resourcesDir, 'memory-database', 'worker.cjs')))

  const resolvedPackaged = resolveDesktopResources({
    isPackaged: true,
    appRoot: staged.appDir,
    resourcesPath: staged.resourcesDir,
    env: {},
  })
  assert.equal(resolvedPackaged.stageDistDir, path.join(staged.appDir, 'stage-dist'))
  assert.equal(resolvedPackaged.workerResourcesDir, path.join(staged.resourcesDir, 'memory-database'))
  assert.equal(resolvedPackaged.windowCaptureExecutable, path.join(staged.resourcesDir, 'native', 'window-capture.exe'))
  assert.equal(resolvedPackaged.shellWindowsIconPath, path.join(staged.resourcesDir, 'assets', 'desktop-mode.ico'))

  const installBefore = transfer.inventory(installDir)
  setTreeReadOnly(installDir, true)

  try {
    // Require relay directly from the read-only staged directory (no workspace node_modules fallback for ws)
    const stagedRelay = require(path.join(staged.appDir, 'relay', 'alibaba-tts.cjs'))
    assert.equal(typeof stagedRelay.handleAlibabaTts, 'function')

    const packagedApp = makeFakeApp({
      isPackaged: true,
      appData: userRoaming,
      userData: path.join(userRoaming, 'Asryna'),
    })
    const ctx = configureDefaultProfile(packagedApp, {
      env: { LOCALAPPDATA: userLocal },
      isPackaged: true,
      platform: 'win32',
    })
    assert.equal(ctx.profile, path.join(userRoaming, 'Asryna'))
    assert.equal(ctx.status, 'initializing')

    // Run real Worker from the READ-ONLY Chinese+space install directory against the Chinese+space userData profile!
    const storeFile = path.join(ctx.profile, 'aisling-store.json')
    const session = {
      id: 'conv-cn-space',
      title: '中文路径测试',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [{ role: 'user', content: '我正在测试包含中文与空格的只读安装目录。', createdAt: Date.now() }],
    }
    const initialStore = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    initialStore['aisling.conversations.v1'] = JSON.stringify({ sessions: [session] })
    fs.writeFileSync(storeFile, JSON.stringify(initialStore))

    const readData = () => JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    const writeData = next => fs.writeFileSync(storeFile, JSON.stringify(next))
    const service = createNoteFormationService({
      profile: ctx.profile,
      resources: resolvedPackaged.workerResourcesDir,
      readData,
      writeData,
      consent: () => true,
      autonomous: true,
      authorize: () => true,
    })
    try {
      await service.recover()
      const committed = commitInitializedProfile(ctx.profile)
      assert.equal(committed.phase, 'committed')

      await service.delivered(session.id, [0])
      await service.flush(session.id)
      const job = await service.next(false)
      assert(job)
      await service.prepare(job.id, job.attempt, [])
      await service.submit(job.id, job.attempt, JSON.stringify({
        items: [{
          action: 'ADD',
          target: null,
          reason: '只读目录与中文路径实测',
          draft: {
            subject: 'S1',
            content: session.messages[0].content,
            kind: 'fact',
            basis: 'direct',
            eventTime: null,
            tags: ['路径测试'],
            sources: [{ label: 'E1', quote: session.messages[0].content }],
          },
        }],
      }))
      await service.recover()
      const recall = await service.recallSnapshot()
      assert.equal(recall.reason, 'ready')
      assert.equal(recall.notes.length, 1)
      assert.equal(recall.notes[0].note.content, session.messages[0].content)
    } finally {
      await service.close()
    }

    // Prove ZERO files were created or mutated inside the read-only installation directory!
    const installAfter = transfer.inventory(installDir)
    assert.deepEqual(
      installAfter.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
      installBefore.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    )
  } finally {
    setTreeReadOnly(installDir, false)
    fs.rmSync(sandboxRoot, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('single-instance loser cannot seed a Profile; interrupted receipt resumes with its original ID', () => {
  const scope = makeTempDir('stage2-lock-')
  const profile = path.join(scope, 'profile')
  fs.mkdirSync(profile)
  const app = makeFakeApp({ isPackaged: true })
  const opts = { env: { AISLING_DEV_PROFILE: profile, AISLING_LOCAL_CACHE_DIR: path.join(scope, 'cache') } }
  app.requestSingleInstanceLock = () => false
  assert.throws(() => configureDefaultProfile(app, opts, true), /already in use/)
  assert.deepEqual(fs.readdirSync(profile), [])
  const interrupted = { version: 1, id: require('node:crypto').randomUUID(), phase: 'initializing', startedAt: Date.now() }
  const pending = path.join(profile, initReceiptFile + '.tmp')
  fs.writeFileSync(pending, JSON.stringify(interrupted))
  assert.throws(() => configureDefaultProfile(app, opts, true), /already in use/)
  assert.deepEqual(JSON.parse(fs.readFileSync(pending, 'utf8')), interrupted)
  app.requestSingleInstanceLock = () => true
  const recovered = configureDefaultProfile(app, opts, true)
  assert.equal(recovered.receipt.id, interrupted.id)
  assert.equal(recovered.status, 'initializing')
  assert.equal(fs.existsSync(pending), false)
})
