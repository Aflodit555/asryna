const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { createDesktopUpdates } = require('./desktop-updates.cjs')

function fixture() {
  const calls = []
  const updater = Object.assign(new EventEmitter(), {
    async checkForUpdates() {
      calls.push('check')
      const sha512 = createHash('sha512').update(readFileSync(__filename)).digest('base64')
      return { isUpdateAvailable: true, updateInfo: { version: '0.4.4', files: [{ url: 'setup.exe', sha512 }] } }
    },
    async downloadUpdate() {
      calls.push('download')
      updater.emit('download-progress', { total: 0, percent: 100 })
      updater.emit('download-progress', { total: 500, percent: 56.7 })
      return [__filename]
    },
    quitAndInstall(silent, restart) {
      assert.ok(silent && restart)
      calls.push('install')
    },
  })
  const states = []
  const host = {
    version: '0.4.3', createUpdater: () => updater, notify: state => states.push(state),
    prepare: async () => { calls.push('prepare'); return { ok: true } },
    cancel: async () => { calls.push('cancel'); return { ok: true, restored: true } },
  }
  return { host, updater, calls, states }
}

test('manual updates require separate confirmations, deduplicate and preserve real progress', async () => {
  const { host, updater, calls, states } = fixture()
  const { request } = createDesktopUpdates(host)
  await request('install')
  await Promise.all([request('check'), request('check')])
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.deepEqual(calls, ['check'])
  await Promise.all([request('download'), request('download')])
  assert.deepEqual(states.filter(s => s.phase === 'downloading').map(s => s.percent), [undefined, undefined, 56])
  await request('status')
  assert.equal(states.at(-1).phase, 'ready')
  assert.deepEqual(calls, ['check', 'download'])
  await Promise.all([request('install'), request('install')])
  assert.deepEqual(calls, ['check', 'download', 'prepare', 'install'])
  updater.emit('error', new Error('spawn failed'))
  updater.emit('error', new Error('duplicate'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(states.at(-1).phase, 'installFailed')
  assert.deepEqual(calls.slice(4), ['cancel'])
})

test('failed shutdown blocks installation and allows retry only after recovery', async () => {
  const { host, calls, states } = fixture()
  let restored = true
  host.prepare = async () => ({ ok: false, runtimeRestored: restored })
  const { request } = createDesktopUpdates(host)
  for (const action of ['check', 'download', 'install']) await request(action)
  assert.equal(states.at(-1).phase, 'prepareFailed')
  restored = false
  await request('install')
  assert.equal(states.at(-1).phase, 'restartRequired')
  assert.deepEqual(calls, ['check', 'download'])
})

test('a replaced installer cannot trigger shutdown', async () => {
  const { host, updater, calls, states } = fixture()
  updater.downloadUpdate = async () => [require.resolve('./desktop-updates.cjs')]
  const { request } = createDesktopUpdates(host)
  for (const action of ['check', 'download', 'install']) await request(action)
  assert.equal(states.at(-1).phase, 'installFailed')
  assert.deepEqual(calls, ['check'])
})

test('a failed update check resets to idle after four seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { host, updater, states } = fixture()
  const { request } = createDesktopUpdates(host)
  updater.checkForUpdates = async () => { throw new Error('no published releases') }

  await request('check')
  t.mock.timers.tick(3999)
  await request('status')
  assert.equal(states.at(-1).phase, 'checkFailed')
  t.mock.timers.tick(1)
  assert.equal(states.at(-1).phase, 'idle')
  await request('status')
  assert.equal(states.at(-1).phase, 'idle')
})

test('retry after a network failure reuses listeners and never initiates a download', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { host, updater, states } = fixture()
  const { request } = createDesktopUpdates(host)
  updater.checkForUpdates = async () => { throw new Error('offline') }
  await request('check')
  assert.equal(states.at(-1).phase, 'checkFailed')
  updater.checkForUpdates = async () => ({ isUpdateAvailable: false })
  await request('check')
  t.mock.timers.tick(4000)
  assert.equal(states.at(-1).phase, 'current')
  assert.equal(updater.listenerCount('download-progress'), 1)
  assert.equal(updater.listenerCount('error'), 1)
})
