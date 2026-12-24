import { isValidTimestamp, type NoteRecallContext } from '@aisling/core'
import type { NoteV2Store, NoteRelation, NoteV2Revision } from '../../../stage-desktop/memory-database/store'
import { eligibleConversationEvidence, rankNoteHeads, safeText, terms } from '../../../stage-desktop/memory-text.mjs'
import { isObservationRef, observationSubject, observationTerms } from '../../../stage-desktop/observation-contract.mjs'
import type { ConversationSession } from '../conversation/conversation-store'
import { recallQuery } from './memory-recall'
import { sourceRef } from './formation-evidence'
import { discoverCandidates } from '../../../stage-desktop/note-candidates.mjs'
import speakers from '../../../stage-desktop/memory-subjects.json'

type Head = Awaited<ReturnType<NoteV2Store['listRecallHeads']>>['notes'][number]
type RecallHead = Pick<Head, 'note' | 'grounds'> & {
  observation?: { app: string; title: string; kind: 'desktop-window' | 'foreground-window' | 'media-playback'; endedBy?: string;
    reports: Array<{ reportedAt?: number; excerpt: string }>;
    samples: Array<{ firstReadAt: number; lastReadAt: number; count: number; display: string; cited: string[] }>;
    observedFrom: number; observedThrough: number; formedAt?: number }
}
export interface NoteV2RecallBridge {
  candidates?(query: string, version: string): Promise<{complete: boolean; vectorStatus: string; candidates: Array<{noteId: string; noteVersion: number; channels: string[]; score: number}>}>
  snapshot(): Promise<{ reason: 'ready'; version: string; notes: RecallHead[] }
    | { reason: 'disabled' | 'snapshot-changed' | 'index-incomplete' }>
  current(version: string): Promise<boolean>
  neighbors?(ids: string[], version: string, evolution?: boolean, history?: boolean): Promise<{ notes: Pick<Head, 'note' | 'grounds'>[]; relations: NoteRelation[];
    history?: Array<{ forId: string; revision: NoteV2Revision }>; paths?: Array<{noteId: string; steps: Array<{from: string; to: string; type: string; reason: string}>}> }>
}

const comparisons = new Set(terms('共同 相似 共性 模式 规律 pattern patterns similar common').filter(word => word.length > 1))
const broad = new Set([...comparisons, '经历', '经验', '状态', '偏好', '兴趣', '计划', '事实', '问题',
  '之前', '以前', '后来', '什么', '时候', '记得', '记不', '不记', '我和', '和你', '我们', '你们',
  '有没有', '是不是', '能不能', '怎么', '为什么',
  'about', 'after', 'again', 'also', 'and', 'are', 'before', 'been', 'being', 'but', 'can', 'could', 'did', 'does',
  'during', 'for', 'from', 'had', 'has', 'have', 'how', 'into', 'its', 'just', 'me', 'more', 'not', 'now', 'only',
  'other', 'our', 'out', 'should', 'some', 'tell', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'will', 'with', 'would', 'you', 'your'])
const normalized = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
const iso = (time: unknown) => isValidTimestamp(time) ? new Date(time).toISOString() : undefined
const isObservationHead = (head: RecallHead) => head.note.subject === observationSubject

function observationSearchText(head: RecallHead): string {
  const obs = head.observation
  const cited = [...new Set(obs?.samples.flatMap(sample => sample.cited.length ? sample.cited : [sample.display]) ?? [])]
  return [
    head.note.content,
    ...(head.note.tags ?? []),
    obs?.app ?? '',
    obs?.title ?? '',
    ...cited,
  ].join(' ')
}

/** Compact ranking projection so corroborated observation Notes with many raw samples avoid BM25 length penalty. */
function observationRankText(head: RecallHead): string {
  const obs = head.observation
  const cited = [...new Set(obs?.samples.flatMap(sample => sample.cited) ?? [])]
    .filter(line => !head.note.content.includes(line))
    .slice(0, 2)
    .map(line => line.slice(0, 120))
  return [
    head.note.content,
    ...(head.note.tags ?? []),
    obs?.app ?? '',
    obs?.title ?? '',
    ...cited,
  ].join(' ')
}

function rankUnifiedHeads(queryWords: Iterable<string>, heads: RecallHead[]): RecallHead[] {
  // Use pre-filtered query tokens directly so Chinese bigrams are NOT re-split into high-frequency stop unigrams.
  const words = [...new Set(queryWords)]
  if (!words.length || !heads.length) return []
  const docs = heads.map(head => {
    const body = isObservationHead(head)
      ? observationRankText(head)
      : [head.note.content, head.note.subject, ...(head.note.tags ?? [])].join(' ')
    const tokens = terms(body)
    const tf = new Map<string, number>()
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
    return { head, tf, length: tokens.length }
  })
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1)
  const df = new Map(words.map(word => [word, docs.filter(doc => doc.tf.has(word)).length]))
  return docs.map(doc => ({
    ...doc,
    score: words.reduce((sum, word) => {
      const tf = doc.tf.get(word) ?? 0
      return sum + (tf ? Math.log(1 + (docs.length - (df.get(word) ?? 0) + 0.5) / ((df.get(word) ?? 0) + 0.5)) * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.length / (average || 1))) : 0)
    }, 0),
  })).filter(doc => doc.score > 0)
    .sort((a, b) => b.score - a.score || a.head.note.id.localeCompare(b.head.note.id))
    .slice(0, 10)
    .map(doc => doc.head)
}

async function bounded<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: number | ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<undefined>(resolve => { timer = setTimeout(resolve, ms) })])
  } finally { clearTimeout(timer) }
}

async function originalSources(head: Pick<Head, 'note' | 'grounds'>, sessions: ConversationSession[]) {
  const sources = []
  for (const ref of head.grounds.evidence) {
    const matching = sessions.filter(session => session.id === ref.sessionId)
    const message = matching[0]?.messages[ref.messageIndex]
    if (matching.length !== 1 || !message || typeof message.content !== 'string' || !eligibleConversationEvidence(message)
      || (await sourceRef(ref.sessionId, ref.messageIndex, message)).digest !== ref.digest) return
    sources.push({ role: message.role, content: message.content, at: iso(message.createdAt) })
  }
  return sources.length ? sources : undefined
}

export async function prepareNoteV2Recall(bridge: NoteV2RecallBridge, sessions: ConversationSession[],
  activeId: string, query: string, enabled: () => boolean, onUsed: () => void,
  observationAllowed: () => boolean = () => false): Promise<NoteRecallContext | undefined> {
  if (!safeText(query)) return
  const text = recallQuery(query, sessions.find(session => session.id === activeId))
  const rawTopics = terms(text).filter(word => word.length > 1)
  const filteredTopics = rawTopics.filter(word => !broad.has(word))
  const topics = new Set(filteredTopics.length ? filteredTopics : rawTopics)
  const compares = terms(query).some(word => comparisons.has(word))
  const currentState = /现在|目前|当前|还在|\b(?:now|currently|still)\b/iu.test(query)
  const historical = /后来|过程|经历|以前|之前|曾经|更正|修正|\b(?:history|before|previous)\b/iu.test(query)
  if (!topics.size) return
  const snapshot = await bounded(bridge.snapshot(), 250)
  if (snapshot?.reason !== 'ready' || !enabled()) return

  const observationTopics = new Set(observationTerms(text).filter(word => !broad.has(word)))
  const obsEligible = observationAllowed() ? snapshot.notes.filter(({ note, grounds, observation }) =>
    note.status === 'active' && note.subject === observationSubject && grounds.evidence.some(isObservationRef)
    && observation && observation.samples.length > 0 && iso(observation.observedFrom) && iso(observation.observedThrough)
    && safeText(note.content)) : []
  const convEligible = snapshot.notes.filter(({ note, grounds }) => note.status === 'active' && note.subject !== observationSubject
    && grounds.evidence.every(ref => !isObservationRef(ref))
    && grounds.evidence.some(ref => ref.sessionId !== activeId)
    && (note.basis === 'direct' && note.kind !== 'pattern' || !!note.uncertainty)
    && safeText([note.content, note.uncertainty, ...(note.tags ?? [])].join(' ')))
  const eligible: RecallHead[] = [...convEligible, ...obsEligible]

  const obsMatchesTopic = (head: RecallHead) => observationTopics.size > 0
    && observationTerms(observationSearchText(head)).some(word => observationTopics.has(word))
  const convHeads = convEligible.filter(({ note }) =>
    terms([note.content, note.state?.scope, ...(note.tags ?? [])].join(' ')).some(word => topics.has(word)))
  const obsHeads = obsEligible.filter(obsMatchesTopic)
  const ranked = rankUnifiedHeads(topics, [...convHeads, ...obsHeads])

  const origins = new Map<string, string[]>()
  // Lexical/metadata fallback is ready while the optional remote query runs in Main.
  const local = discoverCandidates(text, eligible)
  const hybrid = bridge.candidates && eligible.length
    ? await bounded(bridge.candidates(text, snapshot.version), 1250).catch(() => undefined) : undefined
  if (!enabled()) return
  const merged = hybrid?.candidates ?? local.candidates.map(item => ({ noteId: item.head.note.id, noteVersion: item.head.note.version, channels: item.channels, score: item.score }))
  if (bridge.candidates || local.candidates.length) {
    const known = new Map(eligible.map(head => [head.note.id, head]))
    const lexicalKnown = new Set([...convHeads, ...obsHeads].map(head => head.note.id))
    const fusedScores = new Map<string, { head: RecallHead; score: number }>()
    const addScore = (head: RecallHead, delta: number) => {
      const existing = fusedScores.get(head.note.id) ?? { head, score: 0 }
      existing.score += delta
      fusedScores.set(head.note.id, existing)
    }
    for (const [i, item] of merged.entries()) {
      const head = known.get(item.noteId)
      if (!head || head.note.version !== item.noteVersion) continue
      const hasEmbedding = item.channels.includes('embedding')
      const hasMetadata = item.channels.includes('metadata')
      if (!hasEmbedding && !hasMetadata && !lexicalKnown.has(head.note.id)) continue
      origins.set(item.noteId, item.channels)
      const weight = (hasEmbedding ? 1.25 : 0) + (hasMetadata ? 1.5 : 0) + (item.channels.includes('bm25') ? 0.75 : 0)
      addScore(head, Math.max(weight, 0.75) / (60 + i + 1))
    }
    for (const [i, head] of ranked.entries()) {
      addScore(head, 1.0 / (60 + i + 1))
    }
    const combined = [...fusedScores.values()]
      .sort((a, b) => b.score - a.score || a.head.note.id.localeCompare(b.head.note.id))
      .slice(0, 10)
      .map(entry => entry.head)
    ranked.splice(0, ranked.length, ...combined)
  }
  const lexical = new Set(ranked.map(head => head.note.id))
  if (compares) {
    const [pattern] = rankNoteHeads([...topics].join(' '), convHeads.filter(({ note }) => note.kind === 'pattern'))
    if (pattern) ranked.splice(0, ranked.length, pattern, ...ranked.filter(head => head !== pattern))
  }

  let relations: NoteRelation[] = []
  let paths: NonNullable<Awaited<ReturnType<NonNullable<NoteV2RecallBridge['neighbors']>>>>['paths'] = []
  const histories = new Map<string, { revision: NoteV2Revision; sources: NonNullable<Awaited<ReturnType<typeof originalSources>>> }>()
  if (ranked.length && bridge.neighbors) {
    try {
      const graph = await bounded(bridge.neighbors(ranked.slice(0, 3).map(head => head.note.id), snapshot.version, currentState || historical, historical), 250)
      if (!enabled()) return
      if (graph) {
        const known = new Map(snapshot.notes.map(head => [head.note.id, head]))
        const obsKnown = new Map(obsEligible.map(head => [head.note.id, head]))
        relations = graph.relations.filter(relation => relation.status === 'active'
          && known.get(relation.from)?.note.version === relation.fromVersion && known.get(relation.to)?.note.version === relation.toVersion)
          .slice(0, 16)
        paths = graph.paths?.filter(path => path.steps.length <= 2) ?? []
        const endpoints = new Set(relations.flatMap(relation => [relation.from, relation.to]))
        const availableExtras = graph.notes.flatMap(head => {
          if (!endpoints.has(head.note.id) || known.get(head.note.id)?.note.version !== head.note.version || head.note.status !== 'active') return []
          if (head.note.subject === observationSubject) {
            const fullObs = obsKnown.get(head.note.id)
            return fullObs && observationAllowed() ? [fullObs] : []
          }
          if (!head.grounds.evidence.some(ref => ref.sessionId !== activeId)) return []
          if (!safeText([head.note.content, head.note.uncertainty, ...(head.note.tags ?? [])].join(' '))) return []
          return [head]
        })
        const extra = availableExtras.filter(head => relations.some(relation => [relation.from, relation.to].includes(head.note.id) && (relation.type !== 'ASSOCIATED_WITH'
            || terms(relation.reason).some(term => topics.has(term))
            || (isObservationHead(head) && historical && [relation.from, relation.to].some(id => id !== head.note.id && lexical.has(id)))))
            || paths?.some(path => path.noteId === head.note.id && path.steps.some(step => terms(step.reason).some(term => topics.has(term)))))
          .sort((a, b) => (paths?.find(p => p.noteId === a.note.id)?.steps.length ?? 1) - (paths?.find(p => p.noteId === b.note.id)?.steps.length ?? 1)).slice(0, 6)
        // A semantic seed can have a useful differently-worded neighbour even when every lexical check misses.
        if (!extra.length && [...origins.values()].some(channels => channels.includes('embedding')))
          extra.push(...availableExtras.filter(head => !lexical.has(head.note.id)).slice(0, 1))
        const ordered = [ranked[0]!, ...extra, ...ranked.slice(1)]
        ranked.splice(0, ranked.length, ...[...new Map(ordered.map(head => [head.note.id, head])).values()].slice(0, 12))
        if (historical) for (const item of (graph.history ?? []).slice(0, 3)) {
          const owner = known.get(item.forId), revision = item.revision
          if (!owner || revision.snapshot.subject !== owner.note.subject || revision.snapshot.status === 'retracted'
            || !safeText([revision.snapshot.content, revision.snapshot.uncertainty].join(' '))) continue
          const sources = await originalSources({ note: revision.snapshot, grounds: revision.grounds }, sessions)
          if (sources) histories.set(item.forId, { revision, sources })
        }
      }
    } catch { /* Optional one-hop expansion cannot remove lexical Recall. */ }
  }

  const verifiedConv = new Map<string, NonNullable<Awaited<ReturnType<typeof originalSources>>>>()
  const verifiedObs = new Set<string>()
  for (const head of ranked) {
    if (isObservationHead(head)) {
      if (observationAllowed() && head.observation?.samples.length) verifiedObs.add(head.note.id)
      continue
    }
    const sources = await originalSources(head, sessions)
    if (sources) verifiedConv.set(head.note.id, sources)
  }
  const isVerified = (id: string) => verifiedConv.has(id) || verifiedObs.has(id)
  relations = relations.filter(relation => isVerified(relation.from) && isVerified(relation.to))

  const temporal = relations.filter(relation => ['STATE_CHANGE', 'CONTINUES'].includes(relation.type)
    && (relation.order === 'event' || relation.order === 'report' && snapshot.notes.filter(head => [relation.from, relation.to].includes(head.note.id)).every(head => head.note.eventTime === null)))
  const depth = new Map(ranked.map(head => [head.note.id, 0]))
  let cycle = false
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (const relation of temporal) if ((depth.get(relation.to) ?? 0) <= (depth.get(relation.from) ?? 0)) {
      depth.set(relation.to, (depth.get(relation.from) ?? 0) + 1); changed = true
    }
    if (!changed) break
    if (pass === 7) cycle = true
  }
  if ((currentState || historical) && !cycle) ranked.sort((a, b) => currentState
    ? (depth.get(b.note.id) ?? 0) - (depth.get(a.note.id) ?? 0) : (depth.get(a.note.id) ?? 0) - (depth.get(b.note.id) ?? 0))

  const desktopSerialized = new Set<string>()
  const pool: Array<{ key: string; rawKey?: string; json: string; compact: string; plain: string; sessions: string[]; lexical: boolean; isDesktop: boolean }> = []
  for (const head of ranked) {
    const { note, grounds } = head
    const contentKey = normalized(note.content)
    const links = relations.filter(relation => relation.from === note.id || relation.to === note.id).map(relation => {
      const other = snapshot.notes.find(entry => entry.note.id === (relation.from === note.id ? relation.to : relation.from))
      return { type: relation.type, direction: relation.type === 'CONFLICTS' ? 'unresolved' : relation.type === 'SUPPLEMENTS'
        ? relation.from === note.id ? 'adds-to' : 'has-detail' : relation.type === 'ASSOCIATED_WITH' ? 'associated' : relation.from === note.id ? 'later' : 'earlier',
        basis: relation.basis, order: relation.order, uncertainty: relation.uncertainty, reason: relation.reason, content: other?.note.content }
    })

    if (isObservationHead(head)) {
      if (!verifiedObs.has(note.id) || !head.observation?.samples.length) continue
      const observation = head.observation
      const hasCited = observation.samples.some(sample => sample.cited.length > 0)
      const citedReadings = observation.samples
        .filter(sample => !hasCited || sample.cited.length > 0)
        .map(sample => ({
          at: iso(sample.firstReadAt),
          lines: (sample.cited.length ? sample.cited : [sample.display]).map(line => line.slice(0, 120)),
        }))
        .slice(-3)
      const reports = observation.reports.slice(0, 2).map(report => ({
        ...(iso(report.reportedAt) && { at: iso(report.reportedAt) }),
        excerpt: report.excerpt.slice(0, 180),
      }))
      const observedAt = observation.observedFrom === observation.observedThrough
        ? iso(observation.observedThrough)
        : { from: iso(observation.observedFrom), through: iso(observation.observedThrough) }
      const obsPlain = {
        historicalDesktopObservation: true,
        source: observation.kind === 'media-playback'
          ? (observation.endedBy === 'interactive' ? 'interactive-media-playback' : 'background-media-playback')
          : observation.kind === 'foreground-window' ? 'foreground-window-text' : 'desktop-window-field',
        kind: note.kind,
        content: note.content,
        basis: note.basis,
        uncertainty: note.uncertainty,
        display: { app: observation.app, title: observation.title.slice(0, 80) },
        observedAt,
      }
      const incoming = temporal.filter(relation => relation.to === note.id), outgoing = temporal.filter(relation => relation.from === note.id)
      const unresolved = cycle || relations.some(relation => relation.type === 'CONFLICTS' && [relation.from, relation.to].includes(note.id))
      const obsEvolution = (currentState || historical) && (incoming.length || outgoing.length || unresolved) ? {
        role: unresolved ? 'unresolved' : incoming.length && !outgoing.length ? 'latest-known-report' : 'earlier-experience',
        order: incoming.some(relation => relation.order === 'event') ? 'event' : 'report',
        uncertainty: '保留历史经历；最新报告不保证该状态现在仍有效。',
      } : undefined
      const obsCompact = {
        ...obsPlain,
        ...(citedReadings.length && { cited: citedReadings.map(entry => ({ at: entry.at, lines: entry.lines.map(line => line.slice(0, 80)) })) }),
        ...(reports.length && { userReports: reports.map(report => ({ ...report, excerpt: report.excerpt.slice(0, 120) })) }),
        ...(obsEvolution && { evolution: obsEvolution }),
      }
      const obsFull = {
        ...obsPlain,
        ...(observation.endedBy && { endedBy: observation.endedBy }),
        ...(citedReadings.length && { cited: citedReadings }),
        ...(reports.length && { userReports: reports }),
        ...(obsEvolution && { evolution: obsEvolution }),
        ...(links.length && { relations: links }),
      }
      const plainStr = JSON.stringify(obsPlain)
      const compactStr = JSON.stringify(obsCompact)
      const fullStr = JSON.stringify(obsFull)
      desktopSerialized.add(plainStr)
      desktopSerialized.add(compactStr)
      desktopSerialized.add(fullStr)
      pool.push({
        key: JSON.stringify([note.subject, note.basis, contentKey]),
        sessions: grounds.evidence.map(ref => ref.sessionId),
        lexical: lexical.has(note.id),
        isDesktop: true,
        plain: plainStr,
        compact: compactStr,
        json: fullStr,
      })
      continue
    }

    const sources = verifiedConv.get(note.id)
    if (!sources) continue
    const [first] = sources
    const prefix = first!.role === 'user' ? speakers.user.prefix : speakers.assistant.prefix
    const speaker = first!.role === 'user' ? speakers.user.subject : speakers.assistant.subject
    const reported = first!.role === 'user' ? contentKey.replace(/^用户(?:自述|报告|陈述)[: ]*/u, '') : contentKey
    const original = normalized(first!.content)
    const speech = sources.length === 1 && note.basis === 'direct' && note.subject === speaker
      && (contentKey === original || contentKey === normalized(prefix + first!.content)
        || (reported !== contentKey && (reported === original || reported === original.replace(/^我/u, ''))))
    const incoming = temporal.filter(relation => relation.to === note.id), outgoing = temporal.filter(relation => relation.from === note.id)
    const unresolved = cycle || relations.some(relation => relation.type === 'CONFLICTS' && [relation.from, relation.to].includes(note.id))
    const evolution = (currentState || historical) && (incoming.length || outgoing.length || unresolved) ? {
      role: unresolved ? 'unresolved' : incoming.length && !outgoing.length ? 'latest-known-report' : 'earlier-experience',
      order: incoming.some(relation => relation.order === 'event') ? 'event' : 'report',
      uncertainty: '保留历史经历；最新报告不保证该状态现在仍有效。',
    } : undefined
    const previous = histories.get(note.id)
    const history = previous && { content: previous.revision.snapshot.content, basis: previous.revision.snapshot.basis,
      uncertainty: previous.revision.snapshot.uncertainty, eventTime: previous.revision.snapshot.eventTime,
      version: previous.revision.version, action: previous.revision.action, reason: previous.revision.reason,
      changedAt: iso(previous.revision.changedAt), sources: previous.sources.filter(source => source.content.length <= 800).slice(0, 2) }
    const plain = { kind: note.kind, content: note.content, subject: note.subject, basis: note.basis,
      uncertainty: note.uncertainty, eventTime: note.eventTime, storedAt: iso(note.createdAt),
      sources: sources.map(({ role, at }) => ({ role, at })), ...(note.state && { state: note.state }) }
    const path = paths?.find(path => path.noteId === note.id && path.steps.every(step => isVerified(step.from) && isVerified(step.to)
      && relations.some(link => link.type === step.type && [link.from, link.to].includes(step.from) && [link.from, link.to].includes(step.to))))
    const retrieval = bridge.candidates || path ? { kind: lexical.has(note.id) ? 'direct' : 'associated', channels: origins.get(note.id),
      ...(path && { path: path.steps.map(step => ({ type: step.type, reason: step.reason })), uncertainty: '系统关联导航线索，不是事实证明。' }) } : undefined
    pool.push({
      key: JSON.stringify([note.subject, note.basis, contentKey]),
      rawKey: speech && !links.length ? first!.role + ':' + normalized(first!.content) : undefined,
      sessions: grounds.evidence.map(ref => ref.sessionId),
      lexical: lexical.has(note.id),
      isDesktop: false,
      plain: JSON.stringify(plain),
      compact: JSON.stringify({ ...plain, ...(evolution && { evolution }), ...(retrieval && { retrieval }) }),
      json: JSON.stringify({ ...plain, ...(links.length && { relations: links }),
        ...(evolution && { evolution }), ...(history && { previousRecognition: history }), ...(retrieval && { retrieval }) }),
    })
  }
  if (!pool.length) return
  return {
    current: async () => enabled() && await bounded(bridge.current(snapshot.version), 150) === true && enabled(),
    usesDesktop: items => items.some(item => desktopSerialized.has(item)),
    select(raw, fits) {
      const rawKeys = new Set<string>((raw ? JSON.parse(raw) as Array<{ role: string; content: string }> : [])
        .map(item => item.role + ':' + normalized(item.content)))
      const keys = new Set<string>()
      const covered = new Set<string>()
      const selected: string[] = []
      const allowDesktop = observationAllowed()
      const usablePool = allowDesktop ? pool : pool.filter(item => !item.isDesktop)
      const anchor = usablePool.find(item => item.lexical && !(item.rawKey && rawKeys.has(item.rawKey)) && fits([item.plain]))
      let hasLexical = false
      for (const diversify of [true, false]) {
        for (const item of usablePool) {
          if (selected.length === 3) break
          if (keys.has(item.key) || (item.rawKey && rawKeys.has(item.rawKey))
            || (diversify && item.sessions.every(id => covered.has(id)))) continue
          const packed = [item.json, item.compact, ...(item.lexical || item.isDesktop ? [item.plain] : [])]
            .find(value => fits([...selected, value])
              && (hasLexical || item.lexical || !anchor || fits([...selected, value, anchor.plain])))
          if (!packed) continue
          keys.add(item.key)
          item.sessions.forEach(id => covered.add(id))
          selected.push(packed)
          hasLexical ||= item.lexical
        }
      }
      if (selected.length) onUsed()
      return selected
    },
  }
}
