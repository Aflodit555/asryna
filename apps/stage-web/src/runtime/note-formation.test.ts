import { expect, it, vi } from 'vitest'
import { createNoteFormation, type NoteFormationBridge } from './note-formation'
import type { NoteFormationContext } from '../../../stage-desktop/note-formation-contract.mjs'
import type { ConversationSession } from '../conversation/conversation-store'
import { sourceRef } from './formation-evidence'
import speakers from '../../../stage-desktop/memory-subjects.json'
import { observationContext } from '../../../stage-desktop/observation-contract.mjs'

it('aborts an observation request when the foreground takes priority even if the provider never returns', async () => {
  const ref = { sessionId: 'desktop-observation-aad8edc3-064c-4c6e-ab70-ef2712bade5e' as const, messageIndex: 0, digest: 'a'.repeat(64) }
  const context = observationContext(ref, { kind: 'foreground-window', app: 'Editor', title: 'Draft', states: [
    { value: 'Sampled status', count: 1, firstAt: 1000, lastAt: 1000, firstSequence: 1, lastSequence: 1 },
  ] })
  let claimed = false, busy = false, signal: AbortSignal | undefined
  const bridge: NoteFormationBridge = { delivered: vi.fn(async () => {}), flush: vi.fn(async () => {}),
    next: vi.fn(async allow => allow && !claimed ? (claimed = true, { id: 'observation', attempt: 1,
      kind: 'observation' as const, sessionId: ref.sessionId, refs: [ref] }) : null),
    prepare: vi.fn(async () => context), submit: vi.fn(async () => {}), fail: vi.fn(async () => {}) }
  const queue = createNoteFormation(bridge, () => [], () => undefined, () => busy, () => true)
  try {
    queue.setProvider({ id: 'fixture', complete: request => {
      signal = request.signal
      return new Promise(() => {})
    } })
    await vi.waitFor(() => expect(signal).toBeDefined())
    busy = true
    queue.cancelObservation()
    expect(signal?.aborted).toBe(true)
    await vi.waitFor(() => expect(bridge.fail).toHaveBeenCalledWith('observation', 1, 'cancelled'))
    expect(bridge.submit).not.toHaveBeenCalled()
    expect(bridge.next).toHaveBeenLastCalledWith(false)
  } finally { queue.setProvider(undefined) }
})

it('polls idle semantic work through the existing Provider, and cancels on Provider removal', async () => {
  vi.useFakeTimers()
  let runner: ReturnType<typeof createNoteFormation> | undefined
  try {
    const session: ConversationSession = { id: 'original', title: 'test', createdAt: 1, updatedAt: 2,
      messages: [{ role: 'user', content: '纸舟支持离线导出。', createdAt: 1 }, { role: 'user', content: '补充：仅提供PDF。', createdAt: 2 }] }
    const refs = await Promise.all(session.messages.map((message, i) => sourceRef(session.id, i, message)))
    const context: NoteFormationContext = { mode: 'organization', speakers, notes: refs.map((_, i) => ({ id: 'note-' + i,
      version: 1, status: 'active', createdAt: i + 1, subject: 'profile-user', content: session.messages[i]!.content!,
      kind: 'fact', basis: 'direct', eventTime: null })), evidence: refs.map((ref, i) => ({ ref,
      message: { role: 'user', content: session.messages[i]!.content! }, scope: 'history' })),
      noteGrounds: { 'note-0': [refs[0]!], 'note-1': [refs[1]!] } }
    let busy = true, claimed = false
    const bridge: NoteFormationBridge = { delivered: vi.fn(async () => {}), flush: vi.fn(async () => {}),
      next: vi.fn(async allow => allow && !claimed ? (claimed = true, { id: 'organization-note-0-1', attempt: 1,
        kind: 'organization' as const, sessionId: '', refs }) : null), prepare: vi.fn(async () => context),
      submit: vi.fn(async () => {}), fail: vi.fn(async () => {}) }
    const complete = vi.fn(async () => ({ text: '{"relations":[]}' }))
    runner = createNoteFormation(bridge, () => [session], () => undefined, () => busy)
    runner.setProvider({ id: 'shared', complete })
    await vi.advanceTimersByTimeAsync(0)
    expect(complete).not.toHaveBeenCalled()
    busy = false
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(bridge.submit).toHaveBeenCalledWith('organization-note-0-1', 1, '{"relations":[]}'))
    expect(bridge.delivered).not.toHaveBeenCalled()
    claimed = false
    let signal: AbortSignal | undefined
    runner.setProvider({ id: 'replacement', complete: vi.fn(async request => {
      signal = request.signal
      return new Promise<{ text: string }>(() => {})
    }) })
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(signal).toBeDefined())
    runner.setProvider(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(signal?.aborted).toBe(true)
    expect(bridge.fail).toHaveBeenCalledWith('organization-note-0-1', 1, 'cancelled')
  } finally { runner?.setProvider(undefined); vi.useRealTimers() }
})

it.each([
  ['network', { status: 0, message: 'private credential and response' }, 'provider-network', 'provider'],
  ['temporary HTTP', { status: 503, message: 'private response' }, 'provider-temporary', 'provider'],
  ['authentication', { status: 401, message: 'private credential' }, 'provider-rejected', 'provider'],
  ['provider response parse', new SyntaxError('private response body'), 'invalid-json', 'provider'],
  ['unknown', new Error('private original message'), 'unknown-failure', 'provider'],
] as const)('persists only a stable %s Provider failure descriptor', async (_name, cause, code, phase) => {
  const session: ConversationSession = { id: 'synthetic', title: '', createdAt: 1, updatedAt: 1,
    messages: [{ role: 'user', content: '我喜欢蓝色。' }] }
  const ref = await sourceRef(session.id, 0, session.messages[0]!)
  let claimed = false
  const bridge: NoteFormationBridge = {
    delivered: vi.fn(async () => {}), flush: vi.fn(async () => {}),
    next: vi.fn(async () => claimed ? null : (claimed = true, { id: 'batch', attempt: 1, sessionId: session.id, refs: [ref] })),
    prepare: vi.fn(async (): Promise<NoteFormationContext> => ({ speakers, notes: [], evidence: [{ ref, scope: 'current', message: { role: 'user', content: session.messages[0]!.content! } }] })),
    submit: vi.fn(async () => {}), fail: vi.fn(async () => {}),
  }
  const runner = createNoteFormation(bridge, () => [session], () => undefined)
  try {
    runner.setProvider({ id: 'synthetic', complete: async () => { throw cause } })
    await vi.waitFor(() => expect(bridge.fail).toHaveBeenCalledWith('batch', 1, { code, phase }))
    expect(bridge.submit).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(bridge.fail).mock.calls)).not.toContain('private')
  } finally { runner.setProvider(undefined) }
})

it.each([
  ['not JSON', 'invalid-json', 'parse'],
  ['{"items":[{},{},{},{}]}', 'proposal-shape', 'parse'],
  [JSON.stringify({ items: [{ action: 'ADD', target: null, reason: 'synthetic', draft: {
    content: '我喜欢蓝色。', kind: 'preference', basis: 'direct', subject: 'S1', eventTime: { kind: 'date', date: '2026-02-20' },
    tags: ['蓝色'], sources: [{ label: 'E1', quote: '我喜欢蓝色。' }],
  } }] }), 'draft-date-not-in-quote', 'parse'],
] as const)('keeps response and contract errors distinct without submitting invalid output: %s', async (text, code, phase) => {
  const session: ConversationSession = { id: 'synthetic', title: '', createdAt: 1, updatedAt: 1,
    messages: [{ role: 'user', content: '我喜欢蓝色。' }] }
  const ref = await sourceRef(session.id, 0, session.messages[0]!)
  let claimed = false
  const bridge: NoteFormationBridge = {
    delivered: vi.fn(async () => {}), flush: vi.fn(async () => {}),
    next: vi.fn(async () => claimed ? null : (claimed = true, { id: 'batch', attempt: 1, sessionId: session.id, refs: [ref] })),
    prepare: vi.fn(async (): Promise<NoteFormationContext> => ({ speakers, notes: [], evidence: [{ ref, scope: 'current', message: { role: 'user', content: '我喜欢蓝色。' } }] })),
    submit: vi.fn(async () => {}), fail: vi.fn(async () => {}),
  }
  const runner = createNoteFormation(bridge, () => [session], () => undefined)
  try {
    runner.setProvider({ id: 'synthetic', complete: async () => ({ text }) })
    await vi.waitFor(() => expect(bridge.fail).toHaveBeenCalledWith('batch', 1, { code, phase }))
    expect(bridge.submit).not.toHaveBeenCalled()
  } finally { runner.setProvider(undefined) }
})

it('classifies a timed-out request separately and sends exactly one failure acknowledgement', async () => {
  vi.useFakeTimers()
  const session: ConversationSession = { id: 'synthetic', title: '', createdAt: 1, updatedAt: 1,
    messages: [{ role: 'user', content: '我喜欢蓝色。' }] }
  const ref = await sourceRef(session.id, 0, session.messages[0]!)
  let claimed = false
  const bridge: NoteFormationBridge = {
    delivered: vi.fn(async () => {}), flush: vi.fn(async () => {}),
    next: vi.fn(async () => claimed ? null : (claimed = true, { id: 'batch', attempt: 1, sessionId: session.id, refs: [ref] })),
    prepare: vi.fn(async (): Promise<NoteFormationContext> => ({ speakers, notes: [], evidence: [{ ref, scope: 'current', message: { role: 'user', content: '我喜欢蓝色。' } }] })),
    submit: vi.fn(async () => {}), fail: vi.fn(async () => {}),
  }
  const complete = vi.fn(async () => new Promise<{ text: string }>(() => {}))
  const runner = createNoteFormation(bridge, () => [session], () => undefined)
  try {
    runner.setProvider({ id: 'synthetic', complete })
    await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(45000)
    expect(bridge.fail).toHaveBeenCalledExactlyOnceWith('batch', 1, { code: 'timeout', phase: 'provider' })
  } finally { runner.setProvider(undefined); vi.useRealTimers() }
})

it('enriches interactive visual observations asynchronously with attributed [Visual] facts and never sends raw images over IPC', async () => {
  const recorded: unknown[] = []
  const bridge: NoteFormationBridge = {
    delivered: vi.fn(async () => {}), flush: vi.fn(async () => {}),
    next: vi.fn(async () => null), prepare: vi.fn(async () => { throw new Error('unused') }),
    submit: vi.fn(async () => {}), fail: vi.fn(async () => {}),
    recordInteractiveObservation: vi.fn(async obs => { recorded.push(obs); return { accepted: true } }),
  }
  const complete = vi.fn(async (_req: unknown) => ({ text: '- 聊天窗口展示了猫咪惊讶表情包（😮）与恶魔表情包（😈）' }))
  const runner = createNoteFormation(bridge, () => [], () => undefined, () => false, () => true)
  try {
    runner.setProvider({ id: 'multimodal', supportsImages: true, complete })
    runner.recordInteractiveObservation({
      kind: 'desktop',
      observedAt: Date.now(),
      app: 'AyuGram',
      title: '紫雯 黄 – (17347)',
      excerpt: '',
      sourceStamp: 'stamp-1',
      transientImage: { mimeType: 'image/jpeg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer },
    })
    await vi.waitFor(() => expect(bridge.recordInteractiveObservation).toHaveBeenCalledOnce())
    expect(complete).toHaveBeenCalledOnce()
    expect(complete.mock.calls[0]![0]).toMatchObject({ desktopEvidence: true, enableThinking: false, temperature: 0 })
    const sent = recorded[0] as Record<string, unknown>
    expect(sent.transientImage).toBeUndefined()
    expect(sent.excerpt).toBe('[Visual] 聊天窗口展示了猫咪惊讶表情包（😮）与恶魔表情包（😈）')
  } finally { runner.setProvider(undefined) }
})

it('survives rapid ON -> OFF -> ON provider toggles during an in-flight failure without losing the new wake', async () => {
  const session: ConversationSession = {
    id: 'rapid', title: '', createdAt: 1, updatedAt: 1,
    messages: [{ role: 'user', content: '我每天练习钢琴。' }],
  }
  const ref = await sourceRef(session.id, 0, session.messages[0]!)
  let rejectFirstNext!: (err: Error) => void
  let nextCalls = 0
  let claimedSecond = false
  const bridge: NoteFormationBridge = {
    delivered: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    next: vi.fn(() => {
      nextCalls++
      if (nextCalls === 1) {
        return new Promise<never>((_resolve, reject) => { rejectFirstNext = reject })
      }
      if (!claimedSecond) {
        claimedSecond = true
        return Promise.resolve({ id: 'batch-rapid', attempt: 1, sessionId: session.id, refs: [ref] })
      }
      return Promise.resolve(null)
    }),
    prepare: vi.fn(async (): Promise<NoteFormationContext> => ({
      speakers,
      notes: [],
      evidence: [{ ref, scope: 'current', message: { role: 'user', content: '我每天练习钢琴。' } }],
    })),
    submit: vi.fn(async () => {}),
    fail: vi.fn(async () => {}),
  }
  const firstComplete = vi.fn(async () => ({ text: '{"items":[]}' }))
  const secondComplete = vi.fn(async () => ({ text: '{"items":[]}' }))
  const runner = createNoteFormation(bridge, () => [session], () => undefined)
  try {
    runner.setProvider({ id: 'first', complete: firstComplete })
    await vi.waitFor(() => expect(nextCalls).toBe(1))
    // Rapid OFF -> ON while the first epoch's bridge.next() is still pending.
    runner.setProvider(undefined)
    runner.setProvider({ id: 'second', complete: secondComplete })
    rejectFirstNext(new Error('transient worker restart'))

    await vi.waitFor(() => expect(bridge.submit).toHaveBeenCalledWith('batch-rapid', 1, '{"items":[]}'))
    expect(firstComplete).not.toHaveBeenCalled()
    expect(secondComplete).toHaveBeenCalledOnce()
  } finally {
    runner.setProvider(undefined)
  }
})
