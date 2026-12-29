const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')

// The installer can sit in a writable cache while the user decides when to restart.
async function verifyInstaller(file, expected) {
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('base64') !== expected) throw new Error('installer-changed')
}

function createDesktopUpdates({ version, createUpdater, notify, prepare, cancel }) {
  let state = { version, phase: createUpdater ? 'idle' : 'disabled' }
  /** @type {import('electron-updater').NsisUpdater | undefined} */
  let updater
  let file, sha512
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let checkFailureTimer

  function set(phase, next = state.next, percent = undefined) {
    clearTimeout(checkFailureTimer)
    state = { version, phase, next, percent }
    if (phase === 'checkFailed') {
      checkFailureTimer = setTimeout(() => set('idle', null), 4000).unref()
    }
    notify(state)
  }

  async function launchFailed() {
    if (state.phase !== 'launching') return
    set('recovering')
    const result = await cancel().catch(() => null)
    set(result?.ok && result.restored ? 'installFailed' : 'restartRequired')
  }

  async function request(action) {
    if (action === 'status') return notify(state)
    if (action === 'check' && ['idle', 'current', 'checkFailed', 'installFailed'].includes(state.phase)) {
      // Recreate only after a failed handoff to clear the native install latch and cache.
      if (state.phase === 'installFailed') updater = undefined
      set('checking', null)
      try {
        if (!updater) {
          updater = createUpdater()
          updater.autoDownload = false
          updater.autoInstallOnAppQuit = false
          updater.disableWebInstaller = true
          updater.on('error', () => { void launchFailed() })
          updater.on('download-progress', ({ percent, total }) => {
            if (state.phase !== 'downloading') return
            const known = Number.isFinite(total) && total > 0 && Number.isFinite(percent) && percent >= 0 && percent <= 100
            set('downloading', state.next, known ? Math.floor(percent) : undefined)
          })
        }
        const result = await updater.checkForUpdates()
        if (!result) throw new Error('updater-inactive')
        if (!result.isUpdateAvailable) return set('current')
        const info = result.updateInfo
        sha512 = info.files?.find(item => item.url.toLowerCase().endsWith('.exe'))?.sha512
        if (!sha512) throw new Error('missing-installer')
        set('available', info.version)
      } catch { set('checkFailed') }
    } else if (action === 'download' && ['available', 'downloadFailed'].includes(state.phase)) {
      set('downloading')
      try {
        const paths = await updater.downloadUpdate()
        if (!paths[0]) throw new Error('missing-download')
        file = paths[0]
        set('ready')
      } catch { set('downloadFailed') }
    } else if (action === 'install' && ['ready', 'prepareFailed'].includes(state.phase)) {
      set('preparing')
      try { await verifyInstaller(file, sha512) }
      catch { return set('installFailed') }
      const result = await prepare().catch(() => null)
      if (!result?.ok) return set(result?.runtimeRestored ? 'prepareFailed' : 'restartRequired')
      set('launching')
      // NSIS reports some spawn failures via 'error'. A void return is not success.
      try { updater.quitAndInstall(true, true) }
      catch { await launchFailed() }
    }
  }
  return { request, launching: () => state.phase === 'launching' }
}

module.exports = { createDesktopUpdates }
