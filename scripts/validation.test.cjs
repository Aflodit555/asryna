const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { prune, fixtureRoot } = require('./validation.cjs')

test('only completed validation jobs expire or count towards the oldest-first budget', t => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(require('node:os').tmpdir()), 'asryna-budget-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const now = Date.now()
  function job(name, days) {
    const dir = path.join(base, name)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'data'), '12345')
    if (days) {
      const marker = path.join(dir, '.complete')
      fs.writeFileSync(marker, '')
      fs.utimesSync(marker, new Date(), new Date(now - days * 86400000))
    }
    return dir
  }
  const expired = job('run-expire', 8), older = job('run-older1', 4), recent = job('run-newest', 1)
  const active = job('run-active'), inputs = job('stage2-inputs', 90), kept = job('run-pinned', 9)
  fs.writeFileSync(path.join(kept, '.keep'), '')
  const link = path.join(job('run-linked', 10), 'link')
  fs.symlinkSync(inputs, link, 'junction')
  const options = { base, now, limit: 5 }
  assert.deepEqual(prune({ ...options, preview: true }).map(x => x.dir), [expired, older])
  assert.ok(fs.existsSync(expired))
  assert.deepEqual(prune({ base, now }).map(x => x.dir), [expired])
  assert.deepEqual(prune(options).map(x => x.dir), [older])
  for (const dir of [active, inputs, recent, kept, link]) assert.ok(fs.existsSync(dir))
  assert.throws(() => prune({ base: link }), /Unsafe/)
  fs.unlinkSync(link)
  assert.throws(() => fixtureRoot('../../outside'), /Invalid/)
  const previous = process.env.ASRYNA_VALIDATION_RUN
  try {
    process.env.ASRYNA_VALIDATION_RUN = '../stage2-inputs'
    assert.throws(() => fixtureRoot('test'), /Invalid/)
  } finally {
    if (previous) process.env.ASRYNA_VALIDATION_RUN = previous
    else delete process.env.ASRYNA_VALIDATION_RUN
  }
})
