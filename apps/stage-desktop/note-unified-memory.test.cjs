const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { createNoteFormationService } = require('./note-formation.cjs')
const { createNoteV2Store } = require('./memory-database/store.cjs')
const { messageDigest, observationRecords, observationRef, sourceMessageLookup } = require('./memory-evidence.cjs')
const { isObservationRef, observationKey, observationLimit, observationRetentionMs, observationSubject, observationProposals, observationContext, legacyObservationMeaning } = require('./observation-contract.mjs')

const resources = process.env.AISLING_MEMORY_DB_P0_TEST_RESOURCES
const native = { skip: !resources && 'Prepared Worker required', timeout: 120_000 }
const embeddingConfig = {
  modelId: 'mock/qwen3.7-text-embedding',
  model: 'qwen3.7-text-embedding',
  apiKey: 'test-only',
  endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding',
}
const vector = (a = 1, b = 0) => [a, b, ...Array(1022).fill(0)]

function createFixture({ observationCapacity = 16 } = {}) {
  const root = require('../../scripts/validation.cjs').fixtureRoot('memory-unified')
  fs.mkdirSync(root, { recursive: true })
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(root, 'unified-')))
  const storeFile = path.join(profile, 'aisling-store.json')
  let clock = Date.UTC(2026, 10, 1, 9, 0)
  const sessions = [{ id: 'conv-atlas', title: 'Atlas chat', createdAt: clock, updatedAt: clock, messages: [] }]
  const readData = () => JSON.parse(fs.readFileSync(storeFile, 'utf8'))
  const writeData = next => fs.writeFileSync(storeFile, JSON.stringify(next))
  writeData({ 'aisling.conversations.v1': JSON.stringify({ sessions }) })

  const recipient = JSON.stringify(['openai-compatible', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3.8-flash'])
  let grant = { version: 2, recipient, id: randomUUID() }
  let active = true
  let readable = true
  let consentEnabled = true
  const diag = []

  const appendUser = content => {
    const data = readData()
    const list = JSON.parse(data['aisling.conversations.v1']).sessions
    const message = { role: 'user', content, createdAt: clock }
    list[0].messages.push(message)
    list[0].updatedAt = clock
    writeData({ ...data, 'aisling.conversations.v1': JSON.stringify({ sessions: list }) })
    const index = list[0].messages.length - 1
    return { sessionId: list[0].id, messageIndex: index, digest: messageDigest(message), message }
  }

  const service = () => createNoteFormationService({
    profile,
    resources,
    readData,
    writeData,
    consent: () => consentEnabled,
    autonomous: true,
    now: () => clock,
    observationGrant: () => grant,
    observationActive: () => active,
    observationReadable: () => readable && !!grant,
    observationCapacity,
    observationDiagnostic: (phase, reason, count) => diag.push({ phase, reason, count }),
    embeddingConfig: () => embeddingConfig,
    embeddingRequest: async (_cfg, texts) => texts.map(() => vector()),
  })

  const admin = () => createNoteV2Store(
    async () => ({
      node: path.join(resources, 'runtime/node.exe'),
      entry: path.join(resources, 'worker.cjs'),
      file: path.join(profile, 'memory-note-v2/note-v2.lbdb'),
    }),
    () => {},
    {
      readData,
      isSubjectConfirmed: subject => subject === 'profile-user' || subject === 'aisling' || subject === observationSubject,
      canUseObservation: row => !!row && readable && !!grant,
    },
  )

  return {
    profile,
    diag,
    readData,
    writeData,
    appendUser,
    service,
    admin,
    now: () => clock,
    advance: ms => { clock += ms },
    setActive: v => { active = v },
    setReadable: v => { readable = v },
    setGrant: g => { grant = g },
    setConsent: v => { consentEnabled = v },
    cleanup: () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }),
  }
}

async function runObservationFormation(runtime, { action = 'ADD', target = null, content, kind = 'event', tags = ['Atlas'] }) {
  const job = await runtime.next(true)
  assert(job && job.kind === 'observation', `expected observation job, got ${JSON.stringify(job)}`)
  const ctx = await runtime.prepare(job.id, job.attempt, [])
  assert.equal(ctx.mode, 'observation')
  const payload = {
    items: [{
      ...(action !== 'ADD' ? { action, target } : {}),
      summary: content,
      kind,
      limit: 'outcome',
      tags,
      citations: [{ source: 'O1', line: 1 }],
    }],
  }
  await runtime.submit(job.id, job.attempt, JSON.stringify(payload))
  await runtime.recover()
  return { job, ctx }
}

test('production capacity recovers an oversized historical observation buffer using Worker dependencies even without Formation jobs', native, async () => {
  const f = createFixture({ observationCapacity: observationLimit })
  let runtime = f.service()
  try {
    const accepted = runtime.recordInteractiveObservation({ kind: 'desktop', app: 'Code.exe', title: 'Atlas audit' })
    assert.equal(accepted.accepted, true)
    await runtime.close()
    const base = observationRecords(f.readData())[0]
    const row = { ...base, states: Array.from({ length: 5 }, (_, sample) => ({
      value: Array.from({ length: 5 }, (_, line) => `Atlas historical sample ${sample + 1}: distinct evidence line ${line + 1}`).join('\n'),
      firstAt: f.now() + sample * 1000, lastAt: f.now() + sample * 1000,
      firstSequence: sample + 1, lastSequence: sample + 1, count: 1,
    })) }
    const overflow = Array.from({ length: observationLimit + 8 }, (_, index) => ({
      ...base, id: 'desktop-observation-' + randomUUID(), title: `Atlas archival reading ${index}`,
      states: [{ ...base.states[0], value: `Atlas archival reading ${index}: synthetic evidence` }],
    }))
    f.writeData({ ...f.readData(), [observationKey]: JSON.stringify([row, ...overflow]) })
    f.advance(20 * 60_000)
    const store = f.admin()
    const noteIds = [], refs = []
    try {
      await store.open()
      const add = async (source, citations, summary, contextEvidence = []) => {
        const proposal = observationProposals(JSON.stringify({ items: [{
          summary, kind: 'event', tags: ['Atlas'], limit: 'outcome', citations,
        }] }), observationContext(observationRef(source), source).observation)[0]
        const id = randomUUID(), evidence = proposal.draft.citations.map(citation => citation.ref)
        await store.applyNoteOperation({ action: 'ADD', id, operationId: randomUUID(),
          reason: proposal.reason, meaning: proposal.draft.meaning, sources: { evidence }, contextEvidence })
        noteIds.push(id)
        refs.push(...evidence, ...contextEvidence)
      }
      // More than ten cited positions in the same row, including the last sample and a legacy whole-row reference.
      for (const line of [1, 3, 5]) await add(row,
        Array.from({ length: 5 }, (_, index) => ({ source: 'O' + (index + 1), line })),
        `Atlas terminal displays five matching readings for evidence line ${line}.`,
        line === 1 ? [observationRef(row)] : [])
      // Emulate legacy committed context dependencies, including rows whose original Formation jobs no longer exist.
      const referenced = overflow.slice(0, -3)
      for (let index = 0; index < referenced.length; index += 64) {
        const group = referenced.slice(index, index + 64)
        await add(group[0], [{ source: 'O1', line: 1 }], `Atlas archival display group ${index}.`,
          group.slice(1).map(observationRef))
      }
    } finally { await store.close() }
    const before = sourceMessageLookup(f.readData(), { physical: true })
    assert(observationRecords(f.readData()).length > observationLimit)

    runtime = f.service()
    await runtime.recover()
    const compacted = observationRecords(f.readData())
    assert.equal(compacted.length, overflow.length - 3 + 1)
    assert(compacted.every(r => r.compacted))
    assert.equal(Object.keys(compacted.find(r => r.id === row.id).citedLines).length, 15)
    const after = sourceMessageLookup(f.readData(), { physical: true })
    assert(refs.every(ref => before(ref)?.content && before(ref).content === after(ref)?.content))
    assert.equal(runtime.privacy.pending(), false)

    const media = runtime.recordInteractiveObservation({ kind: 'media', app: 'cloudmusic', title: 'After capacity recovery', artist: 'Synthetic artist' })
    assert.equal(media.accepted, true)
    await runObservationFormation(runtime, { content: 'The player displayed After capacity recovery.', tags: ['music'] })
    await runtime.close()
    runtime = f.service()
    let recall = await runtime.recallSnapshot()
    for (let attempt = 0; recall.reason !== 'ready' && attempt < 12; attempt++) recall = await runtime.recallSnapshot()
    assert.equal(recall.reason, 'ready')
    assert.equal(recall.notes.length, noteIds.length + 1)
    assert(noteIds.every(id => recall.notes.some(head => head.note.id === id)))
    assert(observationRecords(f.readData()).filter(r => !r.compacted).length < observationLimit)
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('legacy whole-observation Note remains eligible after retention compaction', native, async () => {
  const f = createFixture()
  let runtime = f.service()
  try {
    assert(runtime.recordInteractiveObservation({ kind: 'desktop', app: 'Editor', title: 'Legacy status' }).accepted)
    await runtime.close()
    const base = observationRecords(f.readData())[0]
    const row = { ...base, kind: 'desktop-window', field: 'Status', states: [
      { ...base.states[0], value: 'Loading' },
      { ...base.states[0], value: 'Ready', firstAt: f.now() + 1000, lastAt: f.now() + 1000, firstSequence: 2, lastSequence: 2 },
    ] }
    f.writeData({ ...f.readData(), [observationKey]: JSON.stringify([row]) })
    const store = f.admin()
    const noteId = randomUUID()
    try {
      await store.open()
      await store.applyNoteOperation({ action: 'ADD', id: noteId, operationId: randomUUID(),
        reason: 'Legacy sampled display', meaning: legacyObservationMeaning(row),
        sources: { evidence: [observationRef(row)] }, contextEvidence: [] })
    } finally { await store.close() }
    f.advance(observationRetentionMs + 60_000)
    runtime = f.service()
    await runtime.recover()
    const saved = observationRecords(f.readData())[0]
    assert.equal(saved.compacted, true)
    assert.equal(sourceMessageLookup(f.readData())(observationRef(row)).content, 'Loading\nReady')
    const recalled = await runtime.recallSnapshot()
    assert.equal(recalled.reason, 'ready')
    assert.deepEqual(recalled.notes.map(head => head.note.id), [noteId])
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('disabling live Desktop Awareness stops new capture without hiding existing authorized observation Notes', native, async () => {
  const f = createFixture()
  const runtime = f.service()
  try {
    const rec = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — vite.config.ts',
      text: 'Atlas Vite build failed: missing module map-index', observedAt: f.now(),
    })
    assert.equal(rec.accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 窗口显示 Atlas 的 Vite 构建因缺少 map-index 模块而失败。',
      kind: 'project-state',
      tags: ['Atlas', 'Vite'],
    })

    // Turn off live Desktop Awareness capture while preserving observation memory authorization.
    f.setActive(false)
    f.advance(120_000)
    const blockedInteractive = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — new.ts',
      text: 'New live window text after capture off', observedAt: f.now(),
    })
    assert.equal(blockedInteractive.accepted, false)
    assert.equal(blockedInteractive.reason, 'not-authorized')

    runtime.acceptObservation({
      capturedAt: f.now(), sequence: 1, targetHwnd: '9', sourceStamp: 'stamp-9', geometry: '96:800:600',
      focus: { app: 'Code.exe', title: 'Atlas', text: 'Should not be captured when live capture is off' },
      media: [], mic: [], idleSeconds: 0,
    })
    assert.equal(observationRecords(f.readData()).length, 1)

    // Historical observation Note remains readable in Recall snapshot & candidate discovery.
    const snap = await runtime.recallSnapshot()
    assert.equal(snap.reason, 'ready')
    assert.equal(snap.notes.length, 1)
    assert.equal(snap.notes[0].note.subject, observationSubject)
    assert(snap.notes[0].note.content.includes('map-index'))

    const candidates = await runtime.recallCandidates('Atlas Vite map-index', snap.version)
    assert(candidates.candidates.some(c => c.noteId === snap.notes[0].note.id))
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('observation Notes corroborate via NOOP, revise via UPDATE with history, and never mutate profile-user Notes', native, async () => {
  const f = createFixture()
  let runtime = f.service()
  try {
    // Seed a direct profile-user Note first (close runtime before opening admin Worker on the same LadybugDB file).
    await runtime.close()
    const userRef = f.appendUser('我这周在做一个叫 Atlas 的项目，用 Vite 构建。')
    const store = f.admin()
    await store.open()
    const convNoteId = randomUUID()
    try {
      await store.applyNoteOperation({
        action: 'ADD', id: convNoteId, operationId: randomUUID(), reason: '用户直接报告',
        meaning: { content: '用户这周在做 Atlas 项目，使用 Vite 构建。', subject: 'profile-user', basis: 'direct', kind: 'project-state', eventTime: null, tags: ['Atlas', 'Vite'] },
        sources: { evidence: [{ sessionId: userRef.sessionId, messageIndex: userRef.messageIndex, digest: userRef.digest }] },
        contextEvidence: [],
      })
    } finally {
      await store.close()
    }
    runtime = f.service()

    // 1. Initial observation -> ADD
    f.advance(60_000)
    const r1 = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — terminal',
      text: 'Atlas Vite build failed: missing module map-index', observedAt: f.now(),
    })
    assert.equal(r1.accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 终端显示 Atlas 的 Vite 构建失败，提示缺少 map-index 模块。',
      kind: 'project-state',
      tags: ['Atlas', 'Vite'],
    })
    await runtime.syncEmbeddings()

    let snap = await runtime.recallSnapshot()
    const obsNote = snap.notes.find(h => h.note.subject === observationSubject)
    assert(obsNote)
    const obsId = obsNote.note.id
    assert.equal(obsNote.note.version, 1)

    // 2. Repeated observation (15 min later) proposing duplicate ADD -> auto-converted to NOOP corroboration (zero duplicate Note!)
    f.advance(15 * 60_000)
    const r2 = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — terminal',
      text: 'Atlas Vite build failed: missing module map-index (retry)', observedAt: f.now(),
    })
    assert.equal(r2.accepted, true)
    await runObservationFormation(runtime, {
      action: 'ADD',
      content: 'VS Code 终端显示 Atlas 的 Vite 构建失败，提示缺少 map-index 模块。',
      kind: 'project-state',
      tags: ['Atlas', 'Vite'],
    })
    snap = await runtime.recallSnapshot()
    const obsNotesAfterNoop = snap.notes.filter(h => h.note.subject === observationSubject)
    assert.equal(obsNotesAfterNoop.length, 1, 'repeated observation must corroborate existing Note via NOOP, not duplicate')
    assert.equal(obsNotesAfterNoop[0].note.id, obsId)
    assert(obsNotesAfterNoop[0].observation.observedThrough > obsNotesAfterNoop[0].observation.observedFrom)

    // 3. Updated observation -> explicit UPDATE revision (version 2 + preserved v1 NoteRevision + invalidated old embedding)
    f.advance(15 * 60_000)
    const r3 = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — terminal',
      text: 'Atlas Vite build failed at src/map-index.ts:42', observedAt: f.now(),
    })
    assert.equal(r3.accepted, true)
    const job3 = await runtime.next(true)
    const ctx3 = await runtime.prepare(job3.id, job3.attempt, [])
    const obsCandidateIdx = ctx3.observation.candidates.findIndex(c => c.note.id === obsId)
    assert(obsCandidateIdx >= 0, 'existing observation Note must appear in observation candidates')
    const convCandidateIdx = ctx3.observation.candidates.findIndex(c => c.note.id === convNoteId)

    // Verify observationProposals rejects targeting a profile-user conversation Note with UPDATE.
    if (convCandidateIdx >= 0) {
      assert.throws(() => observationProposals(JSON.stringify({
        items: [{
          action: 'UPDATE', target: 'N' + (convCandidateIdx + 1),
          summary: '篡改用户陈述', kind: 'project-state',
          limit: 'outcome', tags: ['Atlas'],
          citations: [{ source: 'O1', line: 1 }],
        }],
      }), ctx3.observation), /invalid-proposal/)
    }

    await runtime.submit(job3.id, job3.attempt, JSON.stringify({
      items: [{
        action: 'UPDATE', target: 'N' + (obsCandidateIdx + 1),
        summary: 'VS Code 终端显示 Atlas 的 Vite 构建在 src/map-index.ts:42 处失败。',
        kind: 'project-state',
        limit: 'outcome',
        tags: ['Atlas', 'Vite'],
        citations: [{ source: 'O1', line: 1 }],
      }],
    }))
    await runtime.recover()

    snap = await runtime.recallSnapshot()
    const updatedObs = snap.notes.find(h => h.note.id === obsId)
    assert.equal(updatedObs.note.version, 2)
    assert(updatedObs.note.content.includes('src/map-index.ts:42'))

    // Verify v1 revision history preserved, old embedding invalidated, and direct store UPDATE against profile-user rejected.
    await runtime.close()
    const checkStore = f.admin()
    await checkStore.open()
    try {
      const rev1 = await checkStore.getRevision(obsId, 1)
      assert(rev1.snapshot.content.includes('缺少 map-index'))
      assert.equal(await checkStore.getEmbedding(obsId), null, 'UPDATE must invalidate stale embedding')
      const rows = observationRecords(f.readData())
      const obsEvidenceRef = { ...observationRef(rows.at(-1)), messageIndex: 1 }
      await assert.rejects(checkStore.applyNoteOperation({
        action: 'UPDATE', id: convNoteId, expectedVersion: 1, operationId: randomUUID(), reason: '越权覆盖',
        meaning: { content: '被观察覆盖的陈述', subject: 'profile-user', basis: 'direct', kind: 'project-state', eventTime: null, tags: ['Atlas'] },
        sources: { evidence: [obsEvidenceRef] },
        contextEvidence: [],
      }), err => ['insufficient-evidence', 'invalid-evidence'].includes(err.code))
    } finally {
      await checkStore.close()
    }
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('cross-modal Organization links conversation and observation Notes across time and survives restart', native, async () => {
  const f = createFixture()
  let runtime = f.service()
  let convId, repoId, errId, okId
  try {
    // Stage 1 (T+0): User conversation Note about Atlas Vite project.
    const u1 = f.appendUser('我这周在做一个叫 Atlas 的项目，用 Vite 构建。')
    const s = f.admin()
    await s.open()
    convId = randomUUID()
    try {
      await s.applyNoteOperation({
        action: 'ADD', id: convId, operationId: randomUUID(), reason: '用户直接报告',
        meaning: { content: '用户这周在做 Atlas 项目，使用 Vite 构建。', subject: 'profile-user', basis: 'direct', kind: 'project-state', eventTime: null, tags: ['Atlas', 'Vite'] },
        sources: { evidence: [{ sessionId: u1.sessionId, messageIndex: u1.messageIndex, digest: u1.digest }] },
        contextEvidence: [],
      })
    } finally {
      await s.close()
    }

    // Stage 2 (T+1h): Observation Note — Atlas repo opened.
    f.advance(60 * 60_000)
    assert.equal(runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — vite.config.ts',
      text: 'Atlas repository opened: vite.config.ts', observedAt: f.now(),
    }).accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 窗口显示已打开 Atlas 仓库的 vite.config.ts。',
      kind: 'project-state',
      tags: ['Atlas', 'Vite'],
    })

    // Stage 3 (T+2h): Observation Note — Atlas Vite build error.
    f.advance(60 * 60_000)
    assert.equal(runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — build output',
      text: 'Atlas Vite build failed: missing module map-index', observedAt: f.now(),
    }).accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 窗口显示 Atlas Vite 构建失败：缺少 map-index。',
      kind: 'project-state',
      tags: ['Atlas', 'Vite'],
    })

    // Stage 4 (T+3h): Observation Note — Atlas Vite build succeeded.
    f.advance(60 * 60_000)
    assert.equal(runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — build output',
      text: 'Atlas Vite build succeeded in 1.8s', observedAt: f.now(),
    }).accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 窗口显示 Atlas Vite 构建在 1.8s 内成功。',
      kind: 'project-state',
      tags: ['Atlas', 'Vite'],
    })

    const snap = await runtime.recallSnapshot()
    assert.equal(snap.notes.length, 4)
    repoId = snap.notes.find(h => h.note.content.includes('vite.config.ts')).note.id
    errId = snap.notes.find(h => h.note.content.includes('构建失败')).note.id
    okId = snap.notes.find(h => h.note.content.includes('1.8s 内成功')).note.id

    // Drain deterministic organize tasks and run background semantic Organization via next(true).
    await runtime.syncEmbeddings()
    for (let i = 0; i < 10; i++) await runtime.organize()

    const linkPairs = [
      { a: repoId, b: convId, type: 'SUPPLEMENTS', scope: 'Atlas Vite 项目', reason: '桌面窗口打开 Atlas 的 vite.config.ts 补充了用户提到的 Atlas Vite 项目具体进展。' },
      { a: repoId, b: errId, type: 'CONTINUES', scope: 'Atlas Vite 构建', reason: '在打开 Atlas 仓库之后，窗口继续记录了 Atlas Vite 构建失败。' },
      { a: errId, b: okId, type: 'STATE_CHANGE', scope: 'Atlas Vite 构建结果', reason: 'Atlas Vite 构建状态从失败（缺少 map-index）变为 1.8s 内成功。' },
    ]
    const committed = new Set()
    for (let step = 0; step < 8 && committed.size < linkPairs.length; step++) {
      f.advance(61_000)
      const orgJob = await runtime.next(true)
      if (!orgJob) break
      assert.equal(orgJob.kind, 'organization')
      const ctx = await runtime.prepare(orgJob.id, orgJob.attempt, [])
      assert.equal(ctx.mode, 'organization')
      const labelOf = noteId => {
        const idx = ctx.notes.findIndex(n => n.id === noteId)
        return idx >= 0 ? 'N' + (idx + 1) : null
      }
      const evidenceFor = noteId => {
        const refs = ctx.noteGrounds[noteId] ?? []
        const idx = ctx.evidence.findIndex(e => refs.some(r => r.sessionId === e.ref.sessionId && r.messageIndex === e.ref.messageIndex && r.digest === e.ref.digest))
        assert(idx >= 0)
        return { label: 'E' + (idx + 1), quote: ctx.evidence[idx].message.content }
      }
      const relations = []
      for (const pair of linkPairs) {
        const key = `${pair.a}->${pair.b}`
        if (committed.has(key) || relations.length >= 2) continue
        const lA = labelOf(pair.a), lB = labelOf(pair.b)
        if (!lA || !lB) continue
        relations.push({
          from: lA, to: lB, type: pair.type, scope: pair.scope, reason: pair.reason,
          sources: [evidenceFor(pair.a), evidenceFor(pair.b)],
        })
        committed.add(key)
      }
      await runtime.submit(orgJob.id, orgJob.attempt, JSON.stringify({ relations }))
      await runtime.recover()
    }
    assert.equal(committed.size, 3, 'all 3 cross-modal relations should be discovered and committed by nextSemantic')
  } finally {
    await runtime.close()
  }

  // Reopen after full Worker restart and verify cross-modal graph traversal in Recall!
  runtime = f.service()
  try {
    const snap = await runtime.recallSnapshot()
    assert.equal(snap.reason, 'ready')
    assert.equal(snap.notes.length, 4)

    const fromConv = await runtime.recallNeighbors([convId], snap.version, true)
    assert(fromConv.relations.some(r => r.type === 'SUPPLEMENTS' && [r.from, r.to].includes(convId) && [r.from, r.to].includes(repoId)))
    assert(fromConv.relations.some(r => r.type === 'CONTINUES' && r.from === repoId && r.to === errId))
    assert(fromConv.relations.every(r => r.basis === 'inferred' && r.uncertainty.length > 0))

    const fromErr = await runtime.recallNeighbors([errId], snap.version, true)
    const stateChange = fromErr.relations.find(r => r.type === 'STATE_CHANGE')
    assert(stateChange, 'STATE_CHANGE edge must survive restart')
    assert.equal(stateChange.from, errId)
    assert.equal(stateChange.to, okId)
    assert.equal(stateChange.order, 'report')
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('FIFO compaction, 30-day raw compaction without deleting formed Notes, HAS_CONTEXT isolation, and 100% revocation cascade', native, async () => {
  const f = createFixture({ observationCapacity: 4 })
  let runtime = f.service()
  let convId, corrId, staleId
  try {
    // 1. Form an observation Note O_stale (Day 0) and O_corr (Day 0).
    const rStale = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — old-bug.ts',
      text: 'Atlas old legacy warning in old-bug.ts', observedAt: f.now(),
    })
    assert.equal(rStale.accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 显示 Atlas 的 old-bug.ts 有旧版警告。',
      kind: 'event',
      tags: ['Atlas', 'legacy'],
    })

    f.advance(60_000)
    const rCorr1 = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — core.ts',
      text: 'Atlas core architecture uses LadybugDB graph store', observedAt: f.now(),
    })
    assert.equal(rCorr1.accepted, true)
    await runObservationFormation(runtime, {
      content: 'VS Code 显示 Atlas 核心架构使用 LadybugDB 图存储。',
      kind: 'project-state',
      tags: ['Atlas', 'LadybugDB'],
    })

    // 2. Form a conversation Note AFTER observation Notes exist -> verify zero observation refs in HAS_CONTEXT!
    f.advance(60_000)
    const u1 = f.appendUser('我打算继续推进 Atlas 的图数据库记忆网络。')
    await runtime.delivered(u1.sessionId, [u1.messageIndex])
    await runtime.flush(u1.sessionId)
    const convJob = await runtime.next(false)
    assert(convJob && !convJob.kind)
    const convCtx = await runtime.prepare(convJob.id, convJob.attempt, [])
    await runtime.submit(convJob.id, convJob.attempt, JSON.stringify({
      items: [{
        action: 'ADD', target: null, reason: '用户直接计划',
        draft: {
          content: '用户报告我打算继续推进 Atlas 的图数据库记忆网络。',
          kind: 'project-state', basis: 'direct', subject: 'S1', eventTime: null, tags: ['Atlas', '图数据库'],
          sources: [{ label: 'E1', quote: '我打算继续推进 Atlas 的图数据库记忆网络。' }],
        },
      }],
    }))
    await runtime.recover()
    let snap = await runtime.recallSnapshot()
    convId = snap.notes.find(h => h.note.subject === 'profile-user').note.id
    staleId = snap.notes.find(h => h.note.content.includes('old-bug.ts')).note.id
    corrId = snap.notes.find(h => h.note.content.includes('LadybugDB')).note.id

    // Verify conversation Note has ZERO observation refs in HAS_CONTEXT.
    await runtime.close()
    const verifyStore = f.admin()
    await verifyStore.open()
    try {
      const convRev = await verifyStore.getRevision(convId, 1)
      assert(convRev.grounds.evidence.every(ref => !isObservationRef(ref)))
      // Also attach a cross-modal SUPPLEMENTS edge between staleId and convId so we test edge detachment on TTL & revocation!
      const staleRev = await verifyStore.getRevision(staleId, 1)
      await verifyStore.applyRelationOperation({
        action: 'LINK', operationId: randomUUID(), type: 'SUPPLEMENTS', scope: 'Atlas 记忆网络', method: 'semantic',
        from: staleId, to: convId, fromVersion: 1, toVersion: 1,
        basis: 'inferred', order: 'unknown', reason: '旧警告观察补充了 Atlas 记忆网络背景。',
        uncertainty: '涉及桌面观察记录，仅作背景补充。',
        sources: { evidence: [staleRev.grounds.evidence[0], convRev.grounds.evidence[0]] },
      })
    } finally {
      await verifyStore.close()
    }
    runtime = f.service()

    // 3. Fill FIFO buffer past observationCapacity=4 to force FIFO compaction of oldest formed raw row (rStale).
    for (let i = 0; i < 3; i++) {
      f.advance(120_000)
      const r = runtime.recordInteractiveObservation({
        kind: 'media', app: 'cloudmusic', title: `Focus Track ${i}`, artist: 'Ambient', observedAt: f.now(),
      })
      assert.equal(r.accepted, true)
      await runObservationFormation(runtime, {
        content: `网易云音乐显示正在播放 Focus Track ${i}。`,
        kind: 'event',
        tags: ['music', `track${i}`],
      })
    }
    const rowsAfterFifo = observationRecords(f.readData())
    const compactedStale = rowsAfterFifo.find(r => r.id === rStale.id)
    assert.equal(compactedStale?.compacted, true, 'FIFO must compact oldest formed raw row into stub')
    await runtime.close()

    // Restart after FIFO compaction -> compacted Note AND its cross-modal edge MUST still be recallable!
    runtime = f.service()
    snap = await runtime.recallSnapshot()
    assert(snap.notes.some(h => h.note.id === staleId), 'FIFO-compacted Note must survive restart')
    assert((await runtime.recallNeighbors([convId], snap.version)).relations.some(r => r.from === staleId && r.to === convId))

    // 4. Advance to Day 25 and corroborate corrId with a fresh observation (O_corr2 via explicit NOOP).
    f.advance(25 * 24 * 60 * 60_000)
    const rCorr2 = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — core.ts',
      text: 'Atlas core architecture uses LadybugDB graph store (verified)', observedAt: f.now(),
    })
    assert.equal(rCorr2.accepted, true)
    const jobCorr2 = await runtime.next(true)
    assert(jobCorr2 && jobCorr2.kind === 'observation')
    const ctxCorr2 = await runtime.prepare(jobCorr2.id, jobCorr2.attempt, [])
    const corrIdx = ctxCorr2.observation.candidates.findIndex(c => c.note.id === corrId)
    assert(corrIdx >= 0, 'corrId must appear as candidate for Day 25 corroboration')
    await runtime.submit(jobCorr2.id, jobCorr2.attempt, JSON.stringify({
      items: [{
        action: 'NOOP', target: 'N' + (corrIdx + 1),
        summary: 'VS Code 显示 Atlas 核心架构使用 LadybugDB 图存储。',
        kind: 'project-state', limit: 'outcome',
        tags: ['Atlas', 'LadybugDB'],
        citations: [{ source: 'O1', line: 1 }],
      }],
    }))
    await runtime.recover()

    // 5. Advance to Day 31 (>30d from Day 0, <30d from Day 25): raw rows >30d compact into stubs while BOTH formed Notes survive!
    f.advance(6 * 24 * 60 * 60_000)
    await runtime.organize()
    snap = await runtime.recallSnapshot()
    assert(snap.notes.some(h => h.note.id === corrId), 'corroborated observation Note must survive Day 31 via compaction of old raw row')
    assert(snap.notes.some(h => h.note.id === staleId), 'uncorroborated formed observation Note must also survive Day 31 via raw compaction')
    assert(snap.notes.some(h => h.note.id === convId), 'conversation Note linked via NOTE_LINK must remain intact')
    assert((await runtime.recallNeighbors([convId], snap.version)).relations.some(r => r.from === staleId && r.to === convId),
      'cross-modal SUPPLEMENTS link must remain valid after Day 31 raw compaction')
    const rowsDay31 = observationRecords(f.readData())
    assert.equal(rowsDay31.find(r => r.id === rCorr1.id)?.compacted, true)
    assert.equal(rowsDay31.find(r => r.id === rStale.id)?.compacted, true)

    // 6. Explicit User Revocation: MUST physically erase ALL raw rows, compacted stubs, observation Notes, Embeddings, and cross-modal edges while preserving convId!
    await runtime.syncEmbeddings()
    f.setGrant(undefined)
    runtime.observationAuthorizationChanged()
    snap = await runtime.recallSnapshot()
    assert.equal(snap.reason, 'ready')
    assert.equal(snap.notes.filter(h => h.note.subject === observationSubject).length, 0)
    assert(snap.notes.some(h => h.note.id === convId), 'conversation Note must survive user observation revocation')
    assert.equal(observationRecords(f.readData()).length, 0, 'all raw and compacted observation rows must be physically erased on revocation')

    await runtime.close()
    const finalStore = f.admin()
    await finalStore.open()
    try {
      assert.equal(await finalStore.getNoteV2(corrId), null)
      assert.equal(await finalStore.getEmbedding(corrId), null)
      assert.equal((await finalStore.listNoteRelations(convId)).relations.length, 0)
      assert(await finalStore.getNoteV2(convId), 'conversation Note remains intact in LadybugDB')
    } finally {
      await finalStore.close()
    }
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('long-term observation lifecycle keeps single uncorroborated Notes past 120d via raw compaction, strips completed relationCommands, and erases 100% on revocation', native, async () => {
  const f = createFixture({ observationCapacity: 3 })
  let runtime = f.service()
  let convId, oneOffId, assocId
  try {
    // 1. Seed a conversation Note + a single one-off valuable observation Note on Day 0.
    const u1 = f.appendUser('我打算把 Atlas 迁移到 LadybugDB 单写者事务模型。')
    await runtime.close()
    const seedStore = f.admin()
    await seedStore.open()
    convId = randomUUID()
    try {
      await seedStore.applyNoteOperation({
        action: 'ADD', id: convId, operationId: randomUUID(), reason: '用户直接报告',
        meaning: { content: '用户打算把 Atlas 迁移到 LadybugDB 单写者事务模型。', subject: 'profile-user', basis: 'direct', kind: 'project-state', eventTime: null, tags: ['Atlas', 'LadybugDB'] },
        sources: { evidence: [{ sessionId: u1.sessionId, messageIndex: u1.messageIndex, digest: u1.digest }] },
        contextEvidence: [],
      })
    } finally {
      await seedStore.close()
    }
    runtime = f.service()

    f.advance(60_000)
    const rOneOff = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'msedge.exe', title: 'LadybugDB Transactions — Docs',
      excerpt: 'LadybugDB Transactions use single-writer MVCC snapshots on Windows', observedAt: f.now(),
    })
    assert.equal(rOneOff.accepted, true)
    await runObservationFormation(runtime, {
      content: 'Edge 窗口显示 LadybugDB 文档说明其在 Windows 上使用单写者 MVCC 快照事务。',
      kind: 'event',
      tags: ['LadybugDB', 'MVCC'],
    })

    // 2. Form a second observation with an association anchor so relationCommands are generated and verify they are stripped after commit.
    f.advance(120_000)
    const rAssoc = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Code.exe', title: 'Atlas — mvcc-lock.ts',
      excerpt: 'Atlas notes: LadybugDB Transactions lock per database file', observedAt: f.now(),
    })
    assert.equal(rAssoc.accepted, true)
    const assocJob = await runtime.next(true)
    const assocCtx = await runtime.prepare(assocJob.id, assocJob.attempt, [])
    const oneOffCandIdx = assocCtx.observation.candidates.findIndex(c => c.note.content.includes('MVCC'))
    assert(oneOffCandIdx >= 0)
    await runtime.submit(assocJob.id, assocJob.attempt, JSON.stringify({
      items: [{
        summary: 'VS Code 显示 Atlas 笔记提到 LadybugDB Transactions 按数据库文件加锁。',
        kind: 'event', limit: 'outcome', tags: ['Atlas', 'LadybugDB'],
        citations: [{ source: 'O1', line: 1 }],
        association: { note: 'N' + (oneOffCandIdx + 1), anchor: 'LadybugDB Transactions' },
      }],
    }))
    await runtime.recover()

    // Completed batches must strip relationCommands immediately so anchor/reason text never lingers in note-formation-jobs.v1.json.
    const jobsAfterCommit = JSON.parse(fs.readFileSync(path.join(f.profile, 'note-formation-jobs.v1.json'), 'utf8'))
    for (const batch of jobsAfterCommit.batches) {
      for (const item of batch.items ?? []) {
        assert.equal(item.relationCommands, undefined, 'completed batch item must not retain relationCommands')
      }
    }

    let snap = await runtime.recallSnapshot()
    oneOffId = snap.notes.find(h => h.note.content.includes('MVCC')).note.id
    assocId = snap.notes.find(h => h.note.content.includes('按数据库文件加锁')).note.id

    // Link N_oneoff -> N_conv via SUPPLEMENTS and embed N_oneoff.
    await runtime.syncEmbeddings()
    await runtime.close()
    const linkStore = f.admin()
    await linkStore.open()
    try {
      const convRev = await linkStore.getRevision(convId, 1)
      const oneOffRev = await linkStore.getRevision(oneOffId, 1)
      await linkStore.applyRelationOperation({
        action: 'LINK', operationId: randomUUID(), type: 'SUPPLEMENTS', scope: 'LadybugDB 事务模型', method: 'semantic',
        from: oneOffId, to: convId, fromVersion: 1, toVersion: 1,
        basis: 'inferred', order: 'unknown', reason: '文档观察补充了 Atlas 迁移至 LadybugDB 单写者事务的背景。',
        uncertainty: '涉及桌面观察记录，仅作背景补充。',
        sources: { evidence: [oneOffRev.grounds.evidence[0], convRev.grounds.evidence[0]] },
      })
    } finally {
      await linkStore.close()
    }
    runtime = f.service()

    // 3. Exceed 4x observationCapacity (3 * 4 = 12) by creating 13 more formed observations — v3 MUST NOT auto-evict N_oneoff!
    for (let i = 0; i < 13; i++) {
      f.advance(120_000)
      const r = runtime.recordInteractiveObservation({
        kind: 'media', app: 'cloudmusic', title: `Study Track ${i}`, artist: 'Piano', observedAt: f.now(),
      })
      assert.equal(r.accepted, true)
      await runObservationFormation(runtime, {
        content: `网易云音乐显示正在播放 Piano 的 Study Track ${i}。`,
        kind: 'event',
        tags: ['music', `study${i}`],
      })
    }

    // 4. Advance clock by 120 DAYS with ZERO new corroboration for N_oneoff, run organize(), and restart Worker!
    f.advance(120 * 24 * 60 * 60_000)
    await runtime.organize()
    await runtime.close()

    runtime = f.service()
    for (let attempt = 0; attempt < 5; attempt++) {
      snap = await runtime.recallSnapshot()
      if (snap.reason === 'ready') break
    }
    assert.equal(snap.reason, 'ready')
    assert(snap.notes.some(h => h.note.id === oneOffId), 'single uncorroborated v3 observation Note must survive 120 days')
    assert(snap.notes.some(h => h.note.id === assocId), 'associated v3 observation Note must survive 120 days')
    const rowsDay120 = observationRecords(f.readData())
    const compactedOneOff = rowsDay120.find(r => r.id === rOneOff.id)
    assert.equal(compactedOneOff?.compacted, true, 'raw observation >30d under v3 must be compacted into a lean provenance stub')
    assert.equal(compactedOneOff.states, undefined)

    // Cross-modal NOTE_LINK, Recall candidates, Revision, and Embedding must ALL remain valid after 120d + compaction + restart!
    const fromConv = await runtime.recallNeighbors([convId], snap.version, true)
    assert(fromConv.relations.some(r => r.from === oneOffId && r.to === convId && r.type === 'SUPPLEMENTS'))
    const cand = await runtime.recallCandidates('LadybugDB MVCC', snap.version)
    assert(cand.candidates.some(c => c.noteId === oneOffId))

    await runtime.close()
    const verify120 = f.admin()
    await verify120.open()
    try {
      assert(await verify120.getRevision(oneOffId, 1))
      assert(await verify120.getEmbedding(oneOffId))
    } finally {
      await verify120.close()
    }

    // 5. Explicit User Revocation on Day 120: 100% physical erasure of raw rows, compacted stubs, Notes, Embeddings, NOTE_LINKs, and job metadata!
    runtime = f.service()
    f.setGrant(undefined)
    runtime.observationAuthorizationChanged()
    snap = await runtime.recallSnapshot()
    assert.equal(snap.reason, 'ready')
    assert.equal(snap.notes.filter(h => h.note.subject === observationSubject).length, 0)
    assert(snap.notes.some(h => h.note.id === convId), 'conversation Note must survive v3 observation revocation')
    assert.equal(observationRecords(f.readData()).length, 0)

    const jobsAfterRevokeRaw = fs.readFileSync(path.join(f.profile, 'note-formation-jobs.v1.json'), 'utf8')
    assert(!jobsAfterRevokeRaw.includes(oneOffId), 'revoked observation Note ID must not linger in note-formation-jobs.v1.json')
    assert(!jobsAfterRevokeRaw.includes(rOneOff.id), 'revoked observation source ID must not linger in note-formation-jobs.v1.json')
    assert(!jobsAfterRevokeRaw.includes('LadybugDB Transactions'), 'revoked observation anchor text must not linger in note-formation-jobs.v1.json')

    await runtime.close()
    const verifyRevoked = f.admin()
    await verifyRevoked.open()
    try {
      assert.equal(await verifyRevoked.getNoteV2(oneOffId), null)
      assert.equal(await verifyRevoked.getEmbedding(oneOffId), null)
      assert.equal((await verifyRevoked.listNoteRelations(convId)).relations.length, 0)
      assert(await verifyRevoked.getNoteV2(convId))
    } finally {
      await verifyRevoked.close()
    }
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('Phase 3: Obsidian mirror visualizes unified Notes and cross-modal edges, cleans up on revocation, and blocks self-echo without blocking normal Obsidian notes', native, async () => {
  const f = createFixture()
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(f.profile, 'Aisling Archive-')))
  const vaultBase = path.basename(vault)
  const mirrorRoot = path.join(vault, 'Aisling Memory')
  const runtime = f.service()
  const waitFor = async (check, label) => {
    for (let i = 0; i < 240; i++) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.fail('Timed out waiting for: ' + label)
  }
  try {
    // Configure unified Obsidian Mirror pointing at our isolated vault.
    const cfg = await runtime.configureMirror({ enabled: true, vault })
    assert.equal(cfg.running, true)

    // 1. Self-echo prevention via BOTH acceptObservation (1Hz) and recordInteractiveObservation:
    //    First establish a legitimate VS Code window track for 10s, then switch to Obsidian viewing Aisling Memory.
    let seq = 1
    runtime.acceptObservation({
      capturedAt: f.now(), sequence: seq++, targetHwnd: '10', sourceStamp: 'stamp-code', geometry: '96:1280:720',
      focus: { app: 'Code.exe', title: 'Atlas — engine.ts', text: 'Compiling Atlas memory graph engine cleanly.' },
      media: [], mic: [], idleSeconds: 0,
    })
    f.advance(4000)
    runtime.acceptObservation({
      capturedAt: f.now(), sequence: seq++, targetHwnd: '10', sourceStamp: 'stamp-code', geometry: '96:1280:720',
      focus: { app: 'Code.exe', title: 'Atlas — engine.ts', text: 'Compiling Atlas memory graph engine cleanly.' },
      media: [], mic: [], idleSeconds: 0,
    })
    f.advance(4000)
    runtime.acceptObservation({
      capturedAt: f.now(), sequence: seq++, targetHwnd: '10', sourceStamp: 'stamp-code', geometry: '96:1280:720',
      focus: { app: 'Code.exe', title: 'Atlas — engine.ts', text: 'Compiling Atlas memory graph engine cleanly.' },
      media: [], mic: [], idleSeconds: 0,
    })
    f.advance(1000)
    // Switch to Obsidian viewing a managed Aisling Memory note (exact real-world title + sidebar dump).
    // The prior VS Code observation flushes cleanly, while the Aisling mirror note itself is blocked!
    runtime.acceptObservation({
      capturedAt: f.now(), sequence: seq++, targetHwnd: '20', sourceStamp: 'stamp-obs-mirror', geometry: '96:1280:720',
      focus: {
        app: 'Obsidian',
        title: `之前与助手一起听过的BIGBAN-ed41eba847 - ${vaultBase} - Obsidian 1.15.1`,
        text: `之前与助手一起听过的BIGBAN-ed41eba847 - ${vaultBase} - Obsidian 1.15.1\n我现在在测试你的记忆链路-444755d984\n要求查看当前电脑屏幕内容-f9cd94e0e3`,
      },
      media: [], mic: [], idleSeconds: 0,
    })
    f.advance(10_000)
    // Also test Properties view, breadcrumb view, Graph View of configured vault, and interactive tool recording.
    for (const selfSample of [
      {
        app: 'Obsidian',
        title: `要求查看当前电脑屏幕内容-f9cd94e0e3 - ${vaultBase} - Obsidian 1.15.1`,
        text: 'aisling_mirror: "v2"\nnote_id: "eef92b2-3c12-4a3a-8dc2-fae2bfa7bdb4"\n## 记忆内容\n用户报告要求查看当前电脑屏幕内容。',
      },
      {
        app: 'Code.exe',
        title: 'notes.md',
        text: 'Aisling Memory / 要求查看当前电脑屏幕内容-f9cd94e0e3\n元数据与来源',
      },
      {
        app: 'Obsidian',
        title: `关系图谱 - ${vaultBase} - Obsidian 1.15.1`,
        text: 'Graph nodes view',
      },
    ]) {
      const interactive = runtime.recordInteractiveObservation({
        kind: 'desktop', app: selfSample.app, title: selfSample.title, excerpt: selfSample.text, observedAt: f.now(),
      })
      assert.equal(interactive.accepted, false)
      assert.equal(interactive.reason, 'filtered')
    }
    const rowsAfterSelf = observationRecords(f.readData())
    assert.equal(rowsAfterSelf.length, 1, 'only prior VS Code observation should persist; zero self-echo observations')
    assert.equal(rowsAfterSelf[0].app, 'Code.exe')

    // 2. Normal Obsidian notes (in another vault AND a normal note in the same vault AND Graph View of another vault) remain allowed!
    f.advance(15_000)
    const normalOtherVault = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Obsidian', title: '读书笔记 - Personal Notes - Obsidian 1.15.1',
      excerpt: '今天读了关于认知架构与情景记忆的一章笔记。', observedAt: f.now(),
    })
    assert.equal(normalOtherVault.accepted, true)
    f.advance(15_000)
    const normalSameVault = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Obsidian', title: `读书清单 - ${vaultBase} - Obsidian 1.15.1`,
      excerpt: '个人书单：设计数据密集型应用、认知心理学导论。', observedAt: f.now(),
    })
    assert.equal(normalSameVault.accepted, true)
    f.advance(15_000)
    const graphOtherVault = runtime.recordInteractiveObservation({
      kind: 'desktop', app: 'Obsidian', title: '关系图谱 - Personal Notes - Obsidian 1.15.1',
      excerpt: 'Personal Notes graph view', observedAt: f.now(),
    })
    assert.equal(graphOtherVault.accepted, true)

    // 3. Unified Obsidian Mirror: form 1 conversation Note + 1 observation Note + cross-modal link, verify mirror output!
    const convRef = f.appendUser('我正在研究 Atlas 内存图谱引擎的构建性能。')
    await runtime.delivered(convRef.sessionId, [convRef.messageIndex])
    await runtime.flush(convRef.sessionId)
    const convJob = await runtime.next(false)
    await runtime.prepare(convJob.id, convJob.attempt, [])
    await runtime.submit(convJob.id, convJob.attempt, JSON.stringify({
      items: [{
        action: 'ADD', target: null, reason: '对话陈述',
        draft: {
          content: '用户正在研究 Atlas 内存图谱引擎的构建性能。',
          kind: 'project-state', basis: 'direct', subject: 'S1', eventTime: null,
          tags: ['Atlas', 'memory-graph'],
          sources: [{ label: 'E1', quote: '我正在研究 Atlas 内存图谱引擎的构建性能。' }],
        },
        semantic: {
          relation: 'independent', target: null, scope: 'Atlas',
          sources: [{ label: 'E1', quote: '我正在研究 Atlas 内存图谱引擎的构建性能。' }], targetSources: [],
        },
      }],
    }))
    await runObservationFormation(runtime, {
      content: 'VS Code 显示 Atlas 内存图谱引擎编译通过。',
      kind: 'project-state',
      tags: ['Atlas', 'engine'],
    })
    let snap = await runtime.recallSnapshot()
    const convId = snap.notes.find(h => h.note.subject === 'profile-user').note.id
    const obsId = snap.notes.find(h => h.note.subject === observationSubject).note.id
    // Add cross-modal link from convId -> obsId so we can verify WikiLink appears AND is removed on revocation!
    await runtime.close()
    const admin = f.admin()
    await admin.open()
    try {
      const convRev = await admin.getRevision(convId, 1)
      const obsRev = await admin.getRevision(obsId, 1)
      await admin.applyRelationOperation({
        action: 'LINK', operationId: randomUUID(), type: 'SUPPLEMENTS', scope: 'Atlas 引擎', method: 'semantic',
        from: convId, to: obsId, fromVersion: 1, toVersion: 1,
        basis: 'inferred', order: 'unknown', reason: '桌面编译状态补充了对话中的性能研究。',
        uncertainty: '涉及桌面观察记录。',
        sources: { evidence: [convRev.grounds.evidence[0], obsRev.grounds.evidence[0]] },
      })
    } finally {
      await admin.close()
    }
    const reopened = f.service()
    try {
      await reopened.configureMirror({ enabled: true, vault })
      await waitFor(async () => {
        const files = await fs.promises.readdir(mirrorRoot).catch(() => [])
        return files.filter(name => name.endsWith('.md')).length === 2
      }, 'unified mirror with conversation + observation Notes')
      const files = (await fs.promises.readdir(mirrorRoot)).filter(name => name.endsWith('.md'))
      const contents = await Promise.all(files.map(async name => ({
        name, text: await fs.promises.readFile(path.join(mirrorRoot, name), 'utf8'),
      })))
      const convFile = contents.find(entry => entry.text.includes(`note_id: "${convId}"`))
      const obsFile = contents.find(entry => entry.text.includes(`note_id: "${obsId}"`))
      assert(convFile && obsFile, 'both conversation and observation Notes must be mirrored')
      assert(convFile.text.includes('source: "conversation"'))
      assert(obsFile.text.includes('source: "desktop-observation"'))
      assert(convFile.text.includes(`[[Aisling Memory/${obsFile.name.slice(0, -3)}]]`), 'cross-modal WikiLink must appear in mirror')

      // 4. Revoking observation memory removes observation mirror file & cross-modal WikiLink while keeping conversation Note!
      f.setGrant(undefined)
      reopened.observationAuthorizationChanged()
      await waitFor(async () => {
        const currentFiles = (await fs.promises.readdir(mirrorRoot).catch(() => [])).filter(name => name.endsWith('.md'))
        if (currentFiles.length !== 1 || currentFiles[0] !== convFile.name) return false
        const updatedConv = await fs.promises.readFile(path.join(mirrorRoot, convFile.name), 'utf8')
        return !updatedConv.includes(obsId) && !updatedConv.includes('[[Aisling Memory/')
      }, 'revocation cleanup of observation mirror file and cross-modal link')
    } finally {
      await reopened.close()
    }
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('Phase 5: SMTC background media intake filters skips/ambiguity, tolerates brief pauses, deduplicates across interactive tools, forms Notes, and erases cleanly on revocation', native, async () => {
  const f = createFixture()
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(f.profile, 'MediaVault-')))
  const mirrorRoot = path.join(vault, 'Aisling Memory')
  const runtime = f.service()
  const waitFor = async (check, label) => {
    for (let i = 0; i < 240; i++) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.fail('Timed out waiting for: ' + label)
  }
  try {
    await runtime.configureMirror({ enabled: true, vault })
    let seq = 1
    const tick = ({ media = [], focusApp = 'Code.exe', focusTitle = 'Atlas — app.ts', focusText = 'Editing TypeScript module.', withWindow = true, idleSeconds = 0 } = {}) => {
      runtime.acceptObservation({
        capturedAt: f.now(),
        sequence: seq++,
        targetHwnd: withWindow ? '10' : '0',
        ...(withWindow && { sourceStamp: 'stamp-code', geometry: '96:1280:720' }),
        focus: { app: focusApp, title: focusTitle, text: focusText },
        media,
        mic: [],
        idleSeconds,
      })
    }

    // 1. Brief skipped song (6 seconds < 15s threshold) must NOT be persisted.
    for (let i = 0; i < 3; i++) {
      tick({ media: [{ app: 'cloudmusic.exe', title: 'Skipped Intro', artist: 'BIGBANG' }] })
      f.advance(3000)
    }
    // 2. Sustained background SMTC playback (packaged AUMID normalized to 'Spotify') across window switches & companion focus (no sourceStamp).
    const liesMedia = [{ app: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify', title: 'LIES', artist: 'BIGBANG' }]
    for (let i = 0; i < 6; i++) {
      tick({ media: liesMedia, withWindow: i % 2 === 0 })
      f.advance(3500)
    }
    // Continuing the same song for another 20s must NOT emit a second duplicate observation.
    for (let i = 0; i < 5; i++) {
      tick({ media: liesMedia })
      f.advance(3500)
    }
    let mediaRows = observationRecords(f.readData()).filter(r => r.kind === 'media-playback')
    assert.equal(mediaRows.length, 1, 'sustained LIES playback emits once while brief skip is dropped')
    assert.equal(mediaRows[0].states[0].activeMs, 35_000)
    assert.equal(mediaRows[0].app, 'Spotify')
    assert.equal(mediaRows[0].title, 'LIES')
    assert(mediaRows[0].states[0].value.includes('Playing: LIES — BIGBANG (Spotify)'))

    // 3. Multi-player simultaneous playback is ambiguous and must NOT record a guess.
    for (let i = 0; i < 6; i++) {
      tick({
        media: [
          { app: 'Spotify', title: 'Track One', artist: 'Artist A' },
          { app: 'msedge.exe', title: 'Ad Video', artist: 'Channel B' },
        ],
      })
      f.advance(3500)
    }
    assert.equal(observationRecords(f.readData()).filter(r => r.kind === 'media-playback').length, 1)

    // 4. Second song with a 6s brief pause mid-playback tolerates pause and still emits once after >=15s active playback!
    const haruMedia = [{ app: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify', title: 'Haru Haru', artist: 'BIGBANG' }]
    for (let i = 0; i < 3; i++) { tick({ media: haruMedia }); f.advance(3500) } // 7s active
    tick({ media: [] }); f.advance(6000) // 6s paused (within 12s grace)
    for (let i = 0; i < 4; i++) { tick({ media: haruMedia }); f.advance(3500) } // +10.5s active => 17.5s active!
    mediaRows = observationRecords(f.readData()).filter(r => r.kind === 'media-playback')
    assert.equal(mediaRows.length, 2, 'Haru Haru must emit once after brief pause + resume')
    assert.equal(mediaRows[1].title, 'Haru Haru')
    assert.equal(mediaRows[1].states[0].activeMs, 17_500)
    assert.equal(mediaRows[0].endedBy, 'sampling-gap')

    // 5. Interactive get_playing_media on the currently playing SMTC track deduplicates cleanly across sources!
    const dupInteractive = runtime.recordInteractiveObservation({
      kind: 'media', app: 'Spotify.exe', title: 'Haru Haru', artist: 'BIGBANG', observedAt: f.now(),
    })
    assert.deepEqual(dupInteractive, { accepted: false, reason: 'deduplicated' })

    // 6. Form Note from background SMTC media observation, verify Recall & Obsidian Mirror, then revoke and verify 100% cleanup!
    f.advance(65_000)
    // Drain any earlier foreground observation if present until we get the media observation batch.
    for (let k = 0; k < 4; k++) {
      f.advance(65_000)
      const job = await runtime.next(true)
      if (!job) break
      const ctx = await runtime.prepare(job.id, job.attempt, [])
      if (job.kind === 'organization') {
        await runtime.submit(job.id, job.attempt, JSON.stringify({ relations: [] }))
        await runtime.recover()
        continue
      }
      const isMedia = ctx.observation.source.kind === 'media-playback'
      await runtime.submit(job.id, job.attempt, JSON.stringify({
        items: [{
          kind: 'event', limit: 'outcome',
          summary: isMedia
            ? `Spotify 后台播放了 BIGBANG 的歌曲《${ctx.observation.source.title}》。`
            : 'VS Code 显示正在编辑 TypeScript 模块。',
          tags: isMedia ? ['BIGBANG', ctx.observation.source.title] : ['TypeScript'],
          citations: [{ source: 'O1', line: 1 }],
        }],
      }))
      await runtime.recover()
    }
    const snap = await runtime.recallSnapshot()
    assert(snap.notes.some(h => h.note.content.includes('LIES')), 'LIES SMTC Note must be recallable')
    assert(snap.notes.some(h => h.note.content.includes('Haru Haru')), 'Haru Haru SMTC Note must be recallable')
    await waitFor(async () => {
      const files = (await fs.promises.readdir(mirrorRoot).catch(() => [])).filter(n => n.endsWith('.md'))
      return files.length === snap.notes.length
    }, 'Obsidian mirror sync of SMTC media Notes')

    f.setGrant(undefined)
    runtime.observationAuthorizationChanged()
    await waitFor(async () => {
      const files = (await fs.promises.readdir(mirrorRoot).catch(() => [])).filter(n => n.endsWith('.md'))
      return files.length === 0
    }, 'Obsidian mirror cleanup after observation revocation')
    const afterRevoke = await runtime.recallSnapshot()
    assert.equal(afterRevoke.notes.length, 0)
  } finally {
    await runtime.close()
    f.cleanup()
  }
})

test('Phase 6-B: decouples cumulativeEvidence > 12 from candidates, blocks HAS_CONTEXT contagion, aggregates rolling dwell, deduplicates cross-source media, and re-verifies UPDATE stale links', native, async () => {
  const { normalizeMediaApp } = require('./observation-contract.mjs')
  assert.equal(normalizeMediaApp('com.bilibili.bilibiliPC'), 'bilibili')
  assert.equal(normalizeMediaApp('com.netease.cloudmusic'), 'cloudmusic')

  const f = createFixture()
  const runtime = f.service()
  try {
    // 1. Seed a conversational Note that overlaps '钢铁侠' so it appears alongside observation candidates
    const convRef = f.appendUser('我很喜欢漫威电影里的钢铁侠战甲设计。')
    await runtime.delivered(convRef.sessionId, [convRef.messageIndex])
    await runtime.flush(convRef.sessionId)
    const convJob = await runtime.next(true)
    const convCtx = await runtime.prepare(convJob.id, convJob.attempt, [])
    await runtime.submit(convJob.id, convJob.attempt, JSON.stringify({
      items: [{
        action: 'ADD', target: null, reason: '用户明确偏好',
        draft: {
          content: '用户报告很喜欢漫威电影里的钢铁侠战甲设计。', kind: 'preference', basis: 'direct',
          subject: 'S1', eventTime: null, tags: ['漫威', '钢铁侠'],
          sources: [{ label: 'E1', quote: convCtx.evidence[0].message.content }],
        },
        semantic: {
          relation: 'independent', target: null, scope: '电影偏好',
          sources: [{ label: 'E1', quote: convCtx.evidence[0].message.content }], targetSources: [],
        },
      }],
    }))
    await runtime.recover()
    const convNoteId = (await runtime.recallSnapshot()).notes[0].note.id

    // 2. Continuous rolling dwell in the SAME Bilibili window (210s of changing comments every 2s):
    //    MUST emit only 2 raw rows (initial ~8s + 3-min heartbeat), NOT 20+ fragmented rows!
    let seq = 1
    for (let s = 0; s < 105; s++) {
      f.advance(2000)
      runtime.acceptObservation({
        capturedAt: f.now(),
        sequence: seq++,
        targetHwnd: '88',
        sourceStamp: 'stamp-bili-ironman',
        geometry: '96:1280:720',
        focus: {
          app: '哔哩哔哩',
          title: '全网最全最清晰钢铁侠变身合集',
          text: `全网最全最清晰钢铁侠变身合集\n评论批次 #${s}: 马克85 战甲变身太帅了\n弹幕 ${s}: 贾维斯启动`,
        },
        // Simultaneous video-client SMTC with the same video title MUST be deduplicated against foreground-window!
        media: [{ app: 'com.bilibili.bilibiliPC', title: '全网最全最清晰钢铁侠变身合集', artist: 'UP主' }],
        mic: [],
        idleSeconds: 2,
      })
    }
    const rawAfterDwell = observationRecords(f.readData())
    const fgRows = rawAfterDwell.filter(r => r.kind === 'foreground-window')
    const biliMediaRows = rawAfterDwell.filter(r => r.kind === 'media-playback' && r.title.includes('钢铁侠'))
    assert.equal(fgRows.length, 2, `210s continuous dwell must coalesce into 2 rows (got ${fgRows.length})`)
    assert.equal(biliMediaRows.length, 0, 'foreground video SMTC must be deduplicated against active foreground-window')

    // 3. Sliding 30-min media dedup: Back In Black -> Shoot to Thrill -> Back In Black within 20 min deduplicates 2nd Back In Black
    const feedMusic = (title, artist) => {
      for (let i = 0; i < 6; i++) {
        f.advance(3500)
        runtime.acceptObservation({
          capturedAt: f.now(),
          sequence: seq++,
          targetHwnd: '0',
          focus: { app: 'Explorer.EXE', title: 'Desktop', text: '' },
          media: [{ app: 'cloudmusic.exe', title, artist }],
          mic: [],
          idleSeconds: 5,
        })
      }
    }
    feedMusic('Back In Black', 'AC/DC')
    feedMusic('Shoot to Thrill', 'AC/DC')
    f.advance(5 * 60_000)
    feedMusic('Back In Black', 'AC/DC') // Within 30 min despite Shoot to Thrill in between -> deduplicated!
    const bibRowsWithin30 = observationRecords(f.readData()).filter(r => r.kind === 'media-playback' && r.title === 'Back In Black')
    assert.equal(bibRowsWithin30.length, 1, 'Back In Black within 30 min must deduplicate even with another track in between')

    assert.equal(bibRowsWithin30[0].replayed, true)
    assert.equal(bibRowsWithin30[0].states[0].activeMs, 17_500)
    assert.equal(bibRowsWithin30[0].states[0].lastAt - bibRowsWithin30[0].states[0].firstAt, 17_500)

    // 4. Form the Bilibili Note and push its cumulativeEvidence > 14 via repeated UPDATE + NOOP while convNoteId is in candidates:
    //    Verify: (a) NOOP trims multiple O-lines to 1 ref, (b) ZERO conversational HAS_CONTEXT leaks onto the observation Note,
    //    (c) Observation Note STILL appears in candidates even when cumulativeEvidence.length > 14!
    f.advance(65_000)
    const firstObsJob = await runtime.next(true)
    assert.equal(firstObsJob.kind, 'observation')
    const firstObsCtx = await runtime.prepare(firstObsJob.id, firstObsJob.attempt, [])
    await runtime.submit(firstObsJob.id, firstObsJob.attempt, JSON.stringify({
      items: [{
        kind: 'event', limit: 'outcome',
        summary: '哔哩哔哩正在播放《全网最全最清晰钢铁侠变身合集》视频。',
        tags: ['哔哩哔哩', '钢铁侠'],
        citations: [{ source: 'O1', line: 1 }, { source: 'O1', line: 2 }],
      }],
    }))
    await runtime.recover()
    const obsNoteId = (await runtime.recallSnapshot()).notes.find(h => h.note.subject === 'desktop-display').note.id

    // Push 14 interactive follow-up observations (alternating UPDATE & NOOP with 2 O-citations on NOOP) so cumulativeEvidence > 14
    for (let step = 0; step < 14; step++) {
      f.advance(25_000)
      const rec = runtime.recordInteractiveObservation({
        kind: 'desktop', app: '哔哩哔哩', title: '全网最全最清晰钢铁侠变身合集',
        excerpt: `全网最全最清晰钢铁侠变身合集\n第 ${step + 1} 轮战甲细节 MK-${step + 1}\n附加弹幕行 ${step + 1}`,
        sourceStamp: 'stamp-bili-ironman', observedAt: f.now(),
      })
      assert.equal(rec.accepted, true)
      const j = await runtime.next(true)
      assert.equal(j.kind, 'observation')
      const c = await runtime.prepare(j.id, j.attempt, [])
      const targetIdx = c.observation.candidates.findIndex(cand => cand.note.id === obsNoteId)
      assert(targetIdx >= 0, `obsNoteId must remain in candidates at step ${step} even past 12 cumulativeEvidence`)
      assert(c.observation.candidates[targetIdx].observedAt?.through > 0, 'candidate must carry observedAt metadata')
      const targetLabel = 'N' + (targetIdx + 1)
      const isUpdate = step === 0 || step === 13
      await runtime.submit(j.id, j.attempt, JSON.stringify({
        items: [{
          action: isUpdate ? 'UPDATE' : 'NOOP',
          target: targetLabel,
          kind: 'event', limit: 'outcome',
          summary: `哔哩哔哩正在播放《全网最全最清晰钢铁侠变身合集》，已看到第 ${step + 1} 轮 MK-${step + 1} 战甲细节。`,
          tags: ['哔哩哔哩', '钢铁侠'],
          citations: [{ source: 'O1', line: 1 }, { source: 'O1', line: 2 }],
        }],
      }))
      await runtime.recover()
    }
    const headsAfter14 = (await runtime.listRecallHeads()).notes
    const obsHead = headsAfter14.find(h => h.note.id === obsNoteId)
    assert(obsHead.cumulativeEvidence.length > 14, `expected cumulativeEvidence > 14, got ${obsHead.cumulativeEvidence.length}`)
    assert(obsHead.cumulativeEvidence.every(ref => ref.sessionId !== convRef.sessionId),
      'unused conversational candidate/report refs must NEVER leak into observation Note HAS_CONTEXT')

    // 5. Link convNoteId <-> obsNoteId at current version, then UPDATE obsNoteId to next version:
    //    Verify old link becomes stale, and nextSemantic() prioritizes obsNoteId's new version with convNoteId in candidates!
    await runtime.organize()
    const obsCurVer = obsHead.note.version
    await runtime.close()
    const admin = f.admin()
    try {
      await admin.open()
      const convRev = await admin.getRevision(convNoteId, 1)
      const obsRev = await admin.getRevision(obsNoteId, obsCurVer)
      const [fromId, fromVer, toId, toVer] = convNoteId < obsNoteId
        ? [convNoteId, 1, obsNoteId, obsCurVer]
        : [obsNoteId, obsCurVer, convNoteId, 1]
      await admin.applyRelationOperation({
        action: 'LINK', operationId: randomUUID(), type: 'ASSOCIATED_WITH', scope: '钢铁侠主题', method: 'semantic',
        from: fromId, to: toId, fromVersion: fromVer, toVersion: toVer,
        basis: 'inferred', order: 'unknown', reason: '对话偏好与桌面观看同一钢铁侠主题。',
        uncertainty: '系统发现的联想导航线索，不构成因果或事实支持。',
        sources: { evidence: [convRev.grounds.evidence[0], obsRev.grounds.evidence[0]] },
      })
    } finally {
      await admin.close()
    }

    const reopened = f.service()
    try {
      // Trigger one more UPDATE on obsNoteId -> invalidates old link to stale
      f.advance(25_000)
      reopened.recordInteractiveObservation({
        kind: 'desktop', app: '哔哩哔哩', title: '全网最全最清晰钢铁侠变身合集',
        excerpt: '全网最全最清晰钢铁侠变身合集\n最终章纳米战甲 MK-85 细节',
        sourceStamp: 'stamp-bili-ironman', observedAt: f.now(),
      })
      const updJob = await reopened.next(true)
      const updCtx = await reopened.prepare(updJob.id, updJob.attempt, [])
      const updIdx = updCtx.observation.candidates.findIndex(cand => cand.note.id === obsNoteId)
      assert(updIdx >= 0)
      await reopened.submit(updJob.id, updJob.attempt, JSON.stringify({
        items: [{
          action: 'UPDATE', target: 'N' + (updIdx + 1), kind: 'event', limit: 'outcome',
          summary: '哔哩哔哩正在播放《全网最全最清晰钢铁侠变身合集》，已看到最终章纳米战甲 MK-85 细节。',
          tags: ['哔哩哔哩', '钢铁侠'],
          citations: [{ source: 'O1', line: 1 }, { source: 'O1', line: 2 }],
        }],
      }))
      await reopened.recover()

      // Drain any remaining background observations or interleaved semantic Organization:
      // Verify organization job runs BEFORE waiting for all background observations to finish AND includes convNoteId as stale partner!
      let sawReverifyOrg = false
      for (let guard = 0; guard < 12; guard++) {
        f.advance(65_000)
        const j = await reopened.next(true)
        if (!j) break
        if (j.kind === 'organization' && j.id.includes(obsNoteId)) {
          const orgCtx = await reopened.prepare(j.id, j.attempt, [])
          const focusIdx = orgCtx.notes.findIndex(n => n.id === obsNoteId)
          const partnerIdx = orgCtx.notes.findIndex(n => n.id === convNoteId)
          assert(focusIdx >= 0 && partnerIdx >= 0, 'UPDATE re-verification must include previously linked stale partner convNoteId')
          const focusLabel = 'N' + (focusIdx + 1)
          const partnerLabel = 'N' + (partnerIdx + 1)
          const focusEvIdx = orgCtx.evidence.findIndex(e => orgCtx.noteGrounds[obsNoteId].some(g => g.sessionId === e.ref.sessionId && g.messageIndex === e.ref.messageIndex))
          const partnerEvIdx = orgCtx.evidence.findIndex(e => orgCtx.noteGrounds[convNoteId].some(g => g.sessionId === e.ref.sessionId && g.messageIndex === e.ref.messageIndex))
          await reopened.submit(j.id, j.attempt, JSON.stringify({
            relations: [{
              from: focusLabel, to: partnerLabel, type: 'ASSOCIATED_WITH', scope: '钢铁侠主题',
              sources: [
                { label: 'E' + (focusEvIdx + 1), quote: orgCtx.evidence[focusEvIdx].message.content },
                { label: 'E' + (partnerEvIdx + 1), quote: orgCtx.evidence[partnerEvIdx].message.content },
              ],
              reason: '修订后的钢铁侠视频观察仍与用户漫威钢铁侠偏好高度相关。',
            }],
          }))
          await reopened.recover()
          sawReverifyOrg = true
          break
        }
        const c = await reopened.prepare(j.id, j.attempt, [])
        await reopened.submit(j.id, j.attempt, JSON.stringify(j.kind === 'organization' ? { relations: [] } : { items: [] }))
        await reopened.recover()
      }
      assert.equal(sawReverifyOrg, true, 'UPDATEd Note must promptly re-verify its stale link via nextSemantic()')
      const finalSnap = await reopened.recallSnapshot()
      const neighbors = await reopened.recallNeighbors([obsNoteId], finalSnap.version)
      assert(neighbors.relations.some(r => r.status === 'active' && [r.from, r.to].includes(convNoteId)),
        're-verified ASSOCIATED_WITH relation must be restored as active on the updated version')
    } finally {
      await reopened.close()
    }
  } finally {
    await runtime.close()
    f.cleanup()
  }
})
