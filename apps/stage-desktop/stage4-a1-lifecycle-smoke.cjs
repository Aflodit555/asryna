// Isolated real-Electron lifecycle smoke helper for Stage 4-A1 verification.
// Exercises actual Electron Main, real Memory Worker (LadybugDB), and real native
// Windows child processes (`kernel.exe`, `window-capture.exe`) in isolated temporary
// profiles without ever touching the user's real %APPDATA% profile.
const { app } = require('electron')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const { configureDefaultProfile } = require('./desktop-profile.cjs')
const {
  startDesktop,
  prepareForUpdateInstall,
  cancelPreparedUpdate,
} = require('./desktop-app.cjs')
const { writeDesktopData, readDesktopData } = require('./desktop-store.cjs')
const { version: policyVersion } = require('./desktop-awareness-policy.json')

app.disableHardwareAcceleration()
delete process.env.AISLING_STAGE_URL
delete process.env.TYPESAFE_API_KEY

const [mode, appDataDir, localCacheDir, workerResources] = process.argv.slice(2)
if (!mode || !appDataDir || !localCacheDir || !workerResources) {
  console.error('Usage: electron stage4-a1-lifecycle-smoke.cjs <mode> <appDataDir> <localCacheDir> <workerResources>')
  app.exit(2)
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

const hardTimeout = setTimeout(() => {
  console.error('stage4-a1-lifecycle-smoke timed out in mode:', mode)
  app.exit(3)
}, 45_000)
hardTimeout.unref?.()

const diagnosticEvents = []
function startupDiagnostic(event, detail = {}) {
  diagnosticEvents.push({ ...detail, event })
}

;(async () => {
  const profileContext = configureDefaultProfile(app, {
    isPackaged: false,
    env: {
      ...process.env,
      AISLING_APPDATA_DIR: appDataDir,
      AISLING_LOCAL_CACHE_DIR: localCacheDir,
      AISLING_PROFILE_SCOPE: 'user',
    },
    platform: process.platform,
  }, true)

  const workerPids = []
  let activeService
  const win = await startDesktop({
    show: false,
    diagnostics: false,
    noteOnlyForNewProfiles: true,
    requireUnifiedProfile: profileContext.requireUnifiedProfile,
    profileContext,
    startupDiagnostic: /** @type {any} */ (startupDiagnostic),
    noteV2: {
      resources: workerResources,
      onService(service) {
        activeService = service
      },
    },
  })

  for (const row of diagnosticEvents) {
    if (row.event === 'worker-ready' && Number.isInteger(row.pid)) workerPids.push(row.pid)
  }

  const contents = win.contentView.children[0].webContents
  // Wait for renderer bridge to mount
  const bridgeReady = await contents.executeJavaScript(`(async () => {
    for (let i = 0; i < 100; i++) {
      if (window.aislingDesktop && typeof window.aislingDesktop.readDesktopContext === 'function') return true
      await new Promise(r => setTimeout(r, 40))
    }
    return false
  })()`)
  assert.equal(bridgeReady, true, 'Renderer bridge must mount')

  const enableAwarenessInProfile = async () => {
    const recipient = JSON.stringify(['openai-compatible', 'https://example.invalid/v1', 'stage4-fixture'])
    const stored = readDesktopData()
    const currentCfg = stored['aisling.config.v1'] ? JSON.parse(String(stored['aisling.config.v1'])) : {}
    const nextCfg = {
      ...currentCfg,
      consciousness: {
        providerType: 'openai-compatible',
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'fixture-key',
        model: 'stage4-fixture',
        temperature: 1,
      },
      desktopAwareness: {
        enabled: true,
        visualEnabled: true,
        cooldownSeconds: 30,
        jevApiKey: '',
        consent: {
          agreed: true,
          version: policyVersion,
          acceptedAt: Date.now() - 1000,
          recipient,
        },
      },
      memory: { enabled: true },
    }
    writeDesktopData({ ...stored, 'aisling.config.v1': JSON.stringify(nextCfg) })
    const state = await contents.executeJavaScript(`(async () => {
      const status = await window.aislingDesktop.setDesktopAwareness(true)
      await window.aislingDesktop.setDesktopVisual(true)
      await window.aislingDesktop.observeDesktopWindow(crypto.randomUUID(), false, false)
      let sample
      for (let i = 0; i < 15; i++) {
        sample = await window.aislingDesktop.readDesktopContext()
        if (sample && (sample.health === 'ready' || sample.available)) break
        await new Promise(r => setTimeout(r, 150))
      }
      return { status, sample }
    })()`)
    return state
  }

  function listNativeChildPids() {
    if (process.platform !== 'win32') return []
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const out = spawnSync(ps, [
      '-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid}" | Where-Object { $_.Name -in @('kernel.exe','window-capture.exe') } | ForEach-Object { "$($_.Name):$($_.ProcessId)" }`,
    ], { encoding: 'utf8', windowsHide: true })
    return (out.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line => {
      const [name, rawPid] = line.split(':')
      return { name, pid: Number(rawPid) }
    }).filter(row => Number.isInteger(row.pid) && row.pid > 0)
  }

  if (mode === 'normal-idle') {
    const snap = await activeService.recallSnapshot()
    assert.equal(snap.reason, 'disabled', 'Default fresh profile keeps memory disabled until user opts in')
    assert(workerPids.length >= 1 && isPidAlive(workerPids.at(-1)), 'Memory Worker must be alive after fresh profile initialization')
    console.log('STAGE4_A1_SMOKE:' + JSON.stringify({
      mode,
      profile: profileContext.profile,
      workerPid: workerPids.at(-1),
    }))
    clearTimeout(hardTimeout)
    app.quit()
    return
  }

  if (mode === 'normal-awareness-active') {
    const awareness = await enableAwarenessInProfile()
    assert.equal(awareness.status.enabled, true)
    const nativeChildren = listNativeChildPids()
    assert(nativeChildren.some(c => c.name.toLowerCase() === 'kernel.exe'), 'Expected live kernel.exe child before quit')
    assert(nativeChildren.some(c => c.name.toLowerCase() === 'window-capture.exe'), 'Expected live window-capture.exe child before quit')
    console.log('STAGE4_A1_SMOKE:' + JSON.stringify({
      mode,
      profile: profileContext.profile,
      workerPid: workerPids.at(-1),
      nativeChildren,
      awarenessHealth: awareness.sample?.health ?? awareness.status.health,
    }))
    clearTimeout(hardTimeout)
    app.quit()
    return
  }

  if (mode === 'update-prepare-flow') {
    await enableAwarenessInProfile()
    // First prepare + cancel: verify runtime recovers without half-closed state!
    const firstPrep = await prepareForUpdateInstall()
    assert.equal(firstPrep.ok, true)
    assert.equal(firstPrep.stage, 'ready-for-install')
    assert(Number.isInteger(firstPrep.native.observer.pid) && !isPidAlive(firstPrep.native.observer.pid))
    assert(Number.isInteger(firstPrep.native.visual.pid) && !isPidAlive(firstPrep.native.visual.pid))
    // Duplicate call while already prepared is idempotent
    const dupPrep = await prepareForUpdateInstall()
    assert.equal(dupPrep.ok, true)
    assert.equal(dupPrep.alreadyPrepared, true)
    const firstWorkerPid = workerPids.at(-1)
    assert.equal(isPidAlive(firstWorkerPid), false, 'Worker must already be exited when prepareForUpdateInstall resolves ok')

    // Simulate external installer precheck abort -> cancelPreparedUpdate must reopen Memory & Awareness!
    const cancelled = await cancelPreparedUpdate()
    assert.equal(cancelled.ok, true)
    assert.equal(cancelled.restored, true)

    const snapAfterCancel = await activeService.recallSnapshot()
    assert.equal(snapAfterCancel.reason, 'ready')
    const reopenedWorkerPid = diagnosticEvents.filter(e => e.event === 'worker-ready').at(-1)?.pid
    assert(reopenedWorkerPid && reopenedWorkerPid !== firstWorkerPid && isPidAlive(reopenedWorkerPid))

    // Second prepare: final update shutdown before app.quit()
    const finalPrep = await prepareForUpdateInstall()
    assert.equal(finalPrep.ok, true)
    assert.equal(finalPrep.native.observer.ok, true)
    assert.equal(finalPrep.native.visual.ok, true)
    assert.equal(finalPrep.memory.ok, true)
    assert(Number.isInteger(finalPrep.native.observer.pid) && finalPrep.native.observer.pid !== firstPrep.native.observer.pid)
    assert.equal(isPidAlive(finalPrep.native.observer.pid), false)
    assert.equal(isPidAlive(reopenedWorkerPid), false, 'Reopened Worker must exit cleanly on final prepareForUpdateInstall')

    console.log('STAGE4_A1_SMOKE:' + JSON.stringify({
      mode,
      profile: profileContext.profile,
      firstWorkerPid,
      reopenedWorkerPid,
      firstKernelPid: firstPrep.native.observer.pid,
      firstVisualPid: firstPrep.native.visual.pid,
      reopenedKernelPid: finalPrep.native.observer.pid,
      observerVia: finalPrep.native.observer.via ?? finalPrep.native.observer.status,
      visualVia: finalPrep.native.visual.via ?? finalPrep.native.visual.status,
    }))
    clearTimeout(hardTimeout)
    app.quit()
    return
  }

  throw new Error('Unknown smoke mode: ' + mode)
})().catch(error => {
  console.error('STAGE4_A1_SMOKE_ERROR:', error)
  clearTimeout(hardTimeout)
  app.exit(1)
})
