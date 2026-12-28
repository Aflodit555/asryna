const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { runInNewContext } = require('node:vm')
const { createStartupDiagnostics, memoryStartupError } = require('./startup-diagnostics.cjs')

const source = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
const secret = 'private-token-in-test'

async function failedStartup(error, locale, profileFailure = false) {
  const finished = Promise.withResolvers()
  const app = {
    isPackaged: true, getVersion: () => '0.4.2', getPath: () => tmpdir(),
    setName() {}, getLocale: () => locale, quit: finished.resolve,
  }
  let dialog
  runInNewContext(source, {
    process, console: { log() {}, error() {} },
    require(name) {
      if (name === 'electron') return { app, dialog: { showErrorBox: (title, body) => { dialog = { title, body } } } }
      if (name === './desktop-profile.cjs') return { configureDefaultProfile() {
        if (profileFailure) throw error
        return { status: 'initialized' }
      } }
      if (name === './desktop-app.cjs') return { startDesktop() { throw error } }
      return require(name)
    },
  })
  await finished.promise
  assert(dialog)
  return dialog
}

test('startup dialogs distinguish runtime failures, timeouts, locks and verified profile failures', async t => {
  const base = fs.mkdtempSync(path.join(tmpdir(), 'asryna-startup-'))
  const previous = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = base
  t.after(() => {
    if (previous === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previous
    fs.rmSync(base, { recursive: true, force: true })
  })
  for (const [code, phase, reason, zh, en] of [
    ['startup-error', 'database-open', 'database-locked', '记忆数据库正被占用', 'Memory database in use'],
    ['startup-error', 'worker-runtime', undefined, '记忆组件不可用', 'Memory Worker unavailable'],
    ['startup-timeout', 'worker-runtime', undefined, '记忆启动超时', 'Memory startup timed out'],
    ['startup-error', 'database-open', undefined, '记忆无法启动', 'Memory could not start'],
    [secret, 'recovery', undefined, '记忆无法启动', 'Memory could not start'],
  ]) {
    const cause = Object.assign(new Error(secret), { code, phase, reason, causeCode: 'database-error' })
    const error = memoryStartupError(cause, 'recovery', false, false)
    assert.equal(error.cause, cause)
    assert.equal(error.code, code)
    assert.equal(error.causeCode, cause.causeCode)
    for (const [locale, title] of [['zh-CN', zh], ['en-US', en]]) {
      const dialog = await failedStartup(error, locale)
      assert.equal(dialog.title, title)
      assert.doesNotMatch(dialog.body, /损坏|damaged|corrupt|private-token/i)
    }
  }
  const invalid = new Error('invalid-initialized-memory-profile')
  assert.match((await failedStartup(invalid, 'zh-CN', true)).body, /损坏/)
  assert.match((await failedStartup(invalid, 'en-US', true)).body, /damaged/)

  if (process.platform !== 'win32') return
  const dir = path.join(base, 'Asryna', 'Logs')
  const files = fs.readdirSync(dir)
  assert.equal(files.length, 5)
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    assert(!text.includes(secret) && !text.includes(base))
    const rows = text.trim().split('\n').map(line => JSON.parse(line))
    assert.equal(rows[0].version, '0.4.2')
    assert(rows.every(row => row.id === rows[0].id))
    assert.equal(rows.at(-1).event, 'startup-failed')
  }
  const record = createStartupDiagnostics({ isPackaged: true, getPath: () => base, getVersion: () => '0.4.2' })
  record(secret, { code: secret })
  for (let i = 0; i < 300; i++) record('worker-ready', { exe: base, message: secret })
  for (const file of fs.readdirSync(dir)) {
    const data = fs.readFileSync(path.join(dir, file))
    assert(data.length <= 16 * 1024 && !data.includes(secret) && !data.includes(base))
  }
  process.env.LOCALAPPDATA = path.join(dir, files[0])
  assert.match((await failedStartup(invalid, 'zh-CN', true)).body, /损坏/)
})
