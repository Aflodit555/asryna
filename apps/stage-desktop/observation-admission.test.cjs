const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createObservationCollector } = require('./desktop-observation-memory.cjs')
const { observationPrompt, observationProposals, isTransientObservationSurface, validObservation } = require('./observation-contract.mjs')
const { semanticRelationPlan } = require('./note-semantic-contract.mjs')

test('a scroll burst preserves the long reading, newest state and their original sample boundaries', () => {
  let clock = 1000
  const collector = createObservationCollector(() => clock)
  const grant = { version: 2, recipient: 'test', id: 'grant' }
  const rows = []
  for (let i = 0; i < 100; i++) {
    const text = i < 6 ? 'Video intro' : i < 85 ? 'A long reading about the meal' : 'Comment number ' + i
    const row = collector.observe({ sequence: i + 1, capturedAt: clock, sourceStamp: 'window', geometry: '96',
      focus: { app: 'Browser', title: 'Review', text } }, grant)
    if (row) rows.push(row)
    clock += 2000
  }
  assert.equal(rows.length, 2)
  assert(rows.every(validObservation))
  const states = rows[1].states
  assert.equal(states.length, 4)
  assert.equal(states.at(-1).value, 'Comment number 94')
  const reading = states.find(state => state.value === 'A long reading about the meal')
  assert.deepEqual([reading.firstSequence, reading.lastSequence, reading.count], [7, 85, 79])
})

test('skip control-only previews and sensitive surfaces, preserve substantive content in the same app', () => {
  const viewer = { app: 'Chat', title: 'Media viewer', text: '00:42 / 03:12\n音量 100%  亮度 100%  倍速 1.0x' }
  assert(isTransientObservationSurface(viewer))
  assert(!isTransientObservationSurface({ ...viewer, text: 'A labeled diagram of the Atlas migration' }))
  assert(isTransientObservationSurface({ ...viewer, text: 'Explicit adult preview' }, { interactive: true }))
  assert(!isTransientObservationSurface({ app: 'ShellHost', title: 'Atlas', text: 'Draft migration plan' }))
})

test('navigation requires a topical anchor on both literal grounds', () => {
  const ref = { sessionId: 'desktop-observation-11111111-1111-4111-8111-111111111111', messageIndex: 0, digest: 'a'.repeat(64) }
  function navigation(anchor, original) {
    const observed = { ref, source: { kind: 'foreground-window', app: 'CloudMusic', states: [{ value: original }] },
      reports: [], candidates: [{ note: { subject: 'profile-user' }, grounds: [{ ref: { sessionId: 'chat' }, text: original }] }] }
    return observationProposals(JSON.stringify({ items: [{ summary: 'Observed a topic', kind: 'event', tags: [], limit: 'outcome',
      citations: [{ source: 'O1', line: 1 }], association: { note: 'N1', anchor } }] }), observed)[0].navigation
  }
  for (const anchor of ['CloudMusic', 'Playing', '评论区', 'lies']) {
    assert.equal(navigation(anchor, 'CloudMusic Playing 评论区 applies-config.ts'), undefined)
  }
  assert(navigation('钢铁侠', '钢铁侠配乐'))
  assert(navigation('AC/DC', 'Playing Back In Black — AC/DC'))
})

test('a later episode can link to historical evidence but cannot overwrite its Note', () => {
  const ref = { sessionId: 'desktop-observation-11111111-1111-4111-8111-111111111111', messageIndex: 0, digest: 'a'.repeat(64) }
  const later = 1 + 5 * 3600_000
  const source = { kind: 'foreground-window', app: 'Code', title: 'Atlas', states: [
    { value: 'Atlas migration tests passed', firstAt: later, lastAt: later, count: 1 },
  ] }
  const observation = { ref, source, reports: [], candidates: [{
    note: { subject: 'desktop-display', content: 'Atlas migration failed' }, observedAt: { from: 1, through: 1 },
    grounds: [{ ref: { ...ref, digest: 'b'.repeat(64) }, text: 'Atlas migration failed' }],
  }] }
  const shown = JSON.parse(observationPrompt(observation)[1].content).candidates[0]
  assert.equal(shown.note, 'H1')
  assert.equal(shown.gapSinceCandidateMinutes, 300)
  const item = { kind: 'project-state', summary: source.states[0].value, tags: [], limit: 'outcome',
    citations: [{ source: 'O1', line: 1 }] }
  const propose = fields => observationProposals(JSON.stringify({ items: [{ ...item, ...fields }] }), observation)
  assert.throws(() => propose({ action: 'UPDATE', target: 'N1' }), /invalid-proposal/)
  assert.throws(() => propose({ action: 'UPDATE', target: 'H1' }), /invalid-proposal/)
  assert.throws(() => propose({ action: 'NOOP', target: 'H1' }), /invalid-proposal/)
  assert.equal(propose({ association: { note: 'H1', anchor: 'Atlas migration' } })[0].navigation.anchor, 'Atlas migration')
})

test('Organization rejects player-only overlap and treats two works by an artist as navigation', () => {
  const rows = ['First track', 'Second track'].map((title, i) => ({ kind: 'media-playback', app: 'Player',
    title, scope: String(i) }))
  const refs = rows.map((_, i) => ({ sessionId: 'source-' + i, messageIndex: 1, digest: 'a'.repeat(64) }))
  const heads = rows.map((_, i) => ({ note: { id: 'n' + i, status: 'active', version: 1, kind: 'event',
    subject: 'desktop-display', basis: 'inferred' }, grounds: { evidence: [refs[i]] } }))
  function relation(names, scope) {
    const sources = refs.map((ref, i) => ({ ref, quote: 'Playing: ' + names[i] + ' (Player)' }))
    const lookup = ref => {
      const i = refs.indexOf(ref)
      return { kind: 'observation', content: sources[i].quote, observation: rows[i] }
    }
    return semanticRelationPlan('CONTINUES', scope, heads[0], heads[1], sources, lookup, 'model proposed chronology')
  }
  assert.equal(relation(['North', 'South'], 'Playing'), null)
  assert.equal(relation(['North by Atlas', 'South by Atlas'], 'Atlas').type, 'ASSOCIATED_WITH')
})
