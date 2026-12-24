const assert = require('node:assert/strict')
const { test } = require('node:test')
const { formationInput, parseNoteProposals } = require('./note-formation-contract.mjs')
const speakers = require('./memory-subjects.json')

const row = (i, content, scope = 'current', role = 'user') => ({
  ref: { sessionId: 'fixture-' + i, messageIndex: 0, digest: String(i).repeat(64) },
  message: { role, content, createdAt: i }, scope,
})
const context = {
  speakers, notes: [{ id: 'test-note', version: 2, subject: speakers.user.subject, kind: 'fact', basis: 'direct', content: '旧采购状态', eventTime: null }],
  evidence: [
    row(1, '去年考虑购买手碟但没有买，现在已经买了，尚未开始练习。'),
    row(2, '原本计划练习，但没有开始。', 'history'),
    row(3, '我会让手碟飞起来。', 'current', 'assistant'),
    row(4, '2026-02-20 完成练习。'),
  ],
}
const proposal = {
  action: 'ADD', target: null, reason: '用户报告了状态变化',
  draft: {
    content: '用户报告去年未购买手碟，现在已购买但尚未练习。', kind: 'fact', basis: 'direct',
    subject: 'S1', eventTime: null, tags: ['手碟'],
    sources: [{ label: 'E1', quote: context.evidence[0].message.content }],
  },
}
const parse = (item, source = context) => parseNoteProposals(JSON.stringify({ items: [item] }), source)[0]

test('projects temporary labels and binds a v2 draft to exact source, subject and target', () => {
  const request = formationInput(context)
  const input = JSON.parse(request.messages[1].content)
  assert.equal(input.evidence[1].scope, 'history')
  assert.equal(input.candidates[0].subjectAnchor, 'S1')
  assert.doesNotMatch(request.messages[1].content, /fixture-|test-note|digest|version|reflectionId/)
  assert.deepEqual(parseNoteProposals('{"items":[]}', context), [])
  assert.equal(parse(proposal).draft.meaning.eventTime, null)
  assert.equal(parse(proposal).draft.meaning.content, proposal.draft.content)
  assert.deepEqual(parse({ ...proposal, action: 'UPDATE', target: 'N1' }).target, context.notes[0])
  assert.equal(parse({ ...proposal, draft: { ...proposal.draft, subject: 'S3' } }).draft.confirmed, false)
})

test('supports multi-experience inference and requires distinct current-grounded user reports', () => {
  const draft = { ...proposal.draft, kind: 'pattern', basis: 'inferred', uncertainty: '只覆盖两个报告',
    content: '在两次用户报告中，计划未立即转为练习。' }
  const history = { label: 'E2', quote: context.evidence[1].message.content }
  assert.throws(() => parse({ ...proposal, draft }), /insufficient-evidence/)
  assert.throws(() => parse({ ...proposal, draft: { ...draft, sources: [history] } }), /current-source/)
  const result = parse({ ...proposal, draft: { ...draft, sources: [...draft.sources, history] } })
  assert.equal(result.draft.citations.length, 2)
  assert.equal(result.draft.meaning.kind, 'pattern')
})

test('rejects forged labels, quotes, dates, identities and v1 fields', () => {
  for (const [patch, reason] of [
    [{ subject: 'S99' }, /draft-subject/],
    [{ subject: 'profile-user' }, /draft-subject/],
    [{ sources: [{ label: 'E99', quote: '手碟' }] }, /draft-quote/],
    [{ sources: [{ label: 'E1', quote: '从未出现的引文' }] }, /draft-quote/],
    [{ eventTime: { kind: 'date', date: '2026-02-30' } }, /draft-date/],
    [{ eventTime: { kind: 'date', date: '2026-02-20' } }, /not-in-quote/],
    [{ context: 'obsolete' }, /draft-fields/],
  ]) assert.throws(() => parse({ ...proposal, draft: { ...proposal.draft, ...patch } }), reason)
  assert.throws(() => parse({ ...proposal, action: 'UPDATE', target: 'N99' }), /proposal-target/)
  assert.throws(() => parse({ ...proposal, related: ['N99'] }), /proposal-related/)
  assert.throws(() => parse({ ...proposal, origin: 'O1' }), /proposal-fields/)
  const time = { kind: 'date', date: '2026-02-20' }
  assert.deepEqual(parse({ ...proposal, draft: { ...proposal.draft, eventTime: time,
    sources: [{ label: 'E4', quote: '2026-02-20 完成练习' }] } }).draft.meaning.eventTime, time)
})

test('assistant-only speech requires a literal attributed event', () => {
  const quote = context.evidence[2].message.content
  const draft = { ...proposal.draft, subject: 'S2', sources: [{ label: 'E3', quote }] }
  assert.throws(() => parse({ ...proposal, draft }), /assistant-scope/)
  assert.equal(parse({ ...proposal, draft: { ...draft, kind: 'event', content: speakers.assistant.prefix + quote } }).draft.meaning.kind, 'event')
})

test('Phase 4: accepts contiguous multi-clause spans and JSON fences, degrades optional semantic/state on ADD, and isolates bad sibling relations', () => {
  const { parseNoteBatch } = require('./note-formation-contract.mjs')
  const { isCompleteClauseSpan, parseSemanticJudgment, parseSemanticRelations } = require('./note-semantic-contract.mjs')
  const { authorizeOrganization } = require('./note-organization-v2.mjs')
  const { observationContext, observationProposals } = require('./observation-contract.mjs')
  const gdText = '你喜欢听BIGBANG吗，我特比喜欢权志龙这个人，他简直是时尚最前沿的男人'
  const gdQuote = '我特比喜欢权志龙这个人，他简直是时尚最前沿的男人'
  assert.equal(isCompleteClauseSpan(gdText, gdQuote), true)
  assert.equal(isCompleteClauseSpan(gdText, '喜欢权志龙这个人'), false)
  const gdRow = row(5, gdText, 'current', 'user')
  const gdCtx = { speakers, notes: [], candidatesComplete: true, evidence: [gdRow] }
  const gdWire = {
    action: 'ADD', target: null, reason: '明确表达对权志龙的喜爱',
    draft: {
      content: '用户特别喜欢权志龙，认为他是时尚最前沿的男人。', kind: 'preference', basis: 'direct',
      subject: 'S1', eventTime: null, tags: ['BIGBANG', '权志龙'],
      sources: [{ label: 'E1', quote: gdQuote }],
    },
    semantic: {
      relation: 'independent', target: null, scope: '音乐偏好',
      sources: [{ label: 'E1', quote: gdQuote }], targetSources: [],
    },
  }
  const fenced = '```json\n' + JSON.stringify({ items: [gdWire] }) + '\n```'
  const parsed = parseNoteBatch(fenced, gdCtx)
  assert.equal(parsed.length, 1)
  assert(parsed[0].proposal?.semantic, 'contiguous multi-clause span must pass semantic-fragment')
  assert.equal(authorizeOrganization(parsed[0].proposal, { heads: [], complete: true, lookup: () => gdRow.message }), true)
  // Question-bearing quotes still require human review unless kind === 'open-question' (preserving migration approval barrier),
  // whereas quoting the declarative clause span from a mixed utterance auto-authorizes cleanly.
  const gdFullText = '你喜欢听BIGBANG吗？我特别喜欢权志龙这个人，他简直是时尚最前沿的男人。'
  const gdFullRow = row(6, gdFullText, 'current', 'user')
  const gdFullCtx = { speakers, notes: [], candidatesComplete: true, evidence: [gdFullRow] }
  const gdDeclQuote = '我特别喜欢权志龙这个人，他简直是时尚最前沿的男人。'
  const gdDeclWire = {
    ...gdWire,
    draft: { ...gdWire.draft, sources: [{ label: 'E1', quote: gdDeclQuote }] },
    semantic: { ...gdWire.semantic, sources: [{ label: 'E1', quote: gdDeclQuote }] },
  }
  const parsedDecl = parseNoteBatch(JSON.stringify({ items: [gdDeclWire] }), gdFullCtx)
  assert.equal(authorizeOrganization(parsedDecl[0].proposal, { heads: [], complete: true, lookup: () => gdFullRow.message }), true)
  const gdQuestionQuoteWire = {
    ...gdWire,
    draft: { ...gdWire.draft, sources: [{ label: 'E1', quote: gdFullText }] },
    semantic: { ...gdWire.semantic, sources: [{ label: 'E1', quote: gdFullText }] },
  }
  const parsedQuestionQuote = parseNoteBatch(JSON.stringify({ items: [gdQuestionQuoteWire] }), gdFullCtx)
  assert.equal(authorizeOrganization(parsedQuestionQuote[0].proposal, { heads: [], complete: true, lookup: () => gdFullRow.message }), false)
  // Mid-clause clipping still fails parseSemanticJudgment directly, and on ADD strips semantic rather than discarding a valid draft.
  const clipped = structuredClone(gdWire)
  clipped.semantic.sources = [{ label: 'E1', quote: '喜欢权志龙这个人' }]
  assert.throws(() => parseSemanticJudgment(clipped.semantic, gdCtx), /semantic-fragment/)
  const degraded = parseNoteBatch(JSON.stringify({ items: [clipped] }), gdCtx)[0]
  assert(degraded.proposal && !degraded.proposal.semantic && degraded.proposal.semanticError === 'semantic-fragment')
  // Trailing garbage after fence is still rejected as invalid-json.
  assert.throws(() => parseNoteBatch(fenced + '\n解释说明', gdCtx), /invalid-json/)
  // Observation NOOP accepts Markdown fence and omitted redundant summary/kind/tags/limit.
  const obsRef = { sessionId: 'desktop-observation-11111111-1111-4111-8111-111111111111', messageIndex: 0, digest: 'a'.repeat(64) }
  const existingObs = { id: 'obs-1', version: 1, status: 'active', subject: 'desktop-display', kind: 'event', basis: 'inferred',
    content: 'CloudMusic showed LIES.', eventTime: null, tags: ['BIGBANG'], uncertainty: 'Supported by one sampled display state. The actual outcome and actions taken are unknown.' }
  const obsCtx = observationContext(obsRef, { kind: 'foreground-window', app: 'cloudmusic', title: 'LIES - BIGBANG',
    states: [{ value: 'LIES - BIGBANG', firstAt: 1, lastAt: 2, firstSequence: 1, lastSequence: 1, count: 1 }] }, [],
    [{ note: existingObs, grounds: [{ ref: obsRef, text: 'LIES - BIGBANG' }] }])
  const obsParsed = observationProposals('```json\n{"items":[{"action":"NOOP","target":"N1","citations":[{"source":"O1","line":1}]}]}\n```', obsCtx.observation)
  assert.equal(obsParsed[0].action, 'NOOP')
  assert.equal(obsParsed[0].target.id, 'obs-1')
  const recovered = observationProposals(JSON.stringify({ items: [{ action: 'NOOP', target: 'N1',
    citations: [{ source: 'O1', line: 1 }] }] }), obsCtx.observation, true)
  assert.deepEqual(recovered, obsParsed)
  // parseSemanticRelations isolates an invalid second relation while keeping a valid first relation.
  const e1 = row(1, '我开始做 Atlas 记忆项目。'), e2 = row(2, 'Atlas 记忆项目新增了图检索。')
  const n1 = { id: 'n1', version: 1, status: 'active', subject: 'profile-user', kind: 'project-state', basis: 'direct', content: e1.message.content, eventTime: null }
  const n2 = { id: 'n2', version: 1, status: 'active', subject: 'profile-user', kind: 'project-state', basis: 'direct', content: e2.message.content, eventTime: null }
  const orgCtx = { notes: [n1, n2], evidence: [e1, e2], noteGrounds: { n1: [e1.ref], n2: [e2.ref] } }
  const rels = parseSemanticRelations('```json\n' + JSON.stringify({
    relations: [
      { from: 'N1', to: 'N2', type: 'CONTINUES', scope: 'Atlas 项目', reason: '后续进展', sources: [{ label: 'E1', quote: e1.message.content }, { label: 'E2', quote: e2.message.content }] },
      { from: 'N1', to: 'N99', type: 'SUPPLEMENTS', scope: '无效目标', reason: 'bad', sources: [{ label: 'E1', quote: e1.message.content }] },
    ],
  }) + '\n```', orgCtx)
  assert.equal(rels.length, 1)
  assert.equal(rels[0].type, 'CONTINUES')
})
