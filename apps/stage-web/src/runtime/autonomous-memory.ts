import { isValidTimestamp, type AutonomousMemoryContext, type AutonomousStimulus } from '@aisling/core'
import { eligibleConversationEvidence, rankNoteHeads, safeText, terms } from '../../../stage-desktop/memory-text.mjs'
import { isObservationRef, observationSubject, observationTerms } from '../../../stage-desktop/observation-contract.mjs'
import type { ConversationSession } from '../conversation/conversation-store'
import { sourceRef } from './formation-evidence'
import type { NoteV2RecallBridge } from './note-v2-recall'

const SNAPSHOT_TIMEOUT_MS = 180
const CANDIDATES_TIMEOUT_MS = 350
const NEIGHBORS_TIMEOUT_MS = 150
const CURRENT_TIMEOUT_MS = 100
const MAX_MEMORY_CHARS = 1500
const MAX_MEMORY_NOTES = 2
const RECENCY_HALF_LIFE_MS = 7 * 24 * 60 * 60_000

const GENERIC_ENV_TERMS = new Set([
  'code', 'visual', 'studio', 'chrome', 'edge', 'firefox', 'explorer', 'windows', 'desktop',
  'window', 'screen', 'file', 'edit', 'view', 'help', 'settings', 'tab', 'page', 'home',
  'new', 'untitled', 'index', 'main', 'app', 'src', 'test', 'json', 'txt', 'md', 'http', 'https',
  'com', 'www', 'localhost', 'music', 'player', 'playing', 'audio', 'video', 'song', 'track',
  '窗口', '屏幕', '页面', '网页', '文件', '设置', '播放', '音乐', '桌面', '系统',
])

const iso = (time: unknown) => isValidTimestamp(time) ? new Date(time).toISOString() : undefined

async function boundedWithAbort<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), ms)
        if (signal) {
          onAbort = () => resolve(undefined)
          signal.addEventListener('abort', onAbort, { once: true })
        }
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  }
}

export interface AutonomousMemoryQuery {
  readonly query: string
  readonly anchors: ReadonlySet<string>
}

const SENSITIVE_WINDOW_PATTERN = /password|api.?key|access.?token|secret|验证码|密码|口令|密钥|令牌|身份证|银行卡|\bsk-[\w-]{8,}/iu

/**
 * Extracts high-signal environmental topic cues from an autonomous desktop/media candidate.
 * Sanitizes transient numeric IDs/exit codes/emails instead of dropping the whole window,
 * while still failing closed on credential/secret windows or pure UI boilerplate.
 */
export function buildAutonomousMemoryQuery(
  stimulus: AutonomousStimulus,
  situationText?: string,
): AutonomousMemoryQuery | undefined {
  const { source, target } = stimulus.candidate
  const parts: string[] = []
  if (source === 'media') {
    if (target.title.trim()) parts.push(target.title.trim())
    if (target.artist?.trim()) parts.push(target.artist.trim())
    if (target.app.trim()) parts.push(target.app.trim())
  } else {
    if (target.title.trim()) parts.push(target.title.trim())
    if (target.app.trim()) parts.push(target.app.trim())
    if (target.text.trim()) parts.push(target.text.trim().slice(0, 400))
  }
  if (situationText?.trim()) parts.push(situationText.trim().slice(0, 240))
  const rawCombined = parts.join(' ').trim()
  if (!rawCombined || SENSITIVE_WINDOW_PATTERN.test(rawCombined)) return undefined

  const combined = rawCombined
    .replace(/[\r\n\p{Cc}]+/gu, ' ')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\d{7,}|[A-Za-z0-9_+/=-]{32,}/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (!combined || !safeText(combined)) return undefined

  const rawTokens = [...new Set([...observationTerms(combined), ...terms(combined)])]
  const anchors = new Set(
    rawTokens.filter(word => word.length > 1 && !/^\d+$/u.test(word) && !GENERIC_ENV_TERMS.has(word)),
  )
  if (!anchors.size) return undefined
  return { query: combined.slice(0, 500), anchors }
}

type SnapshotHead = Extract<Awaited<ReturnType<NoteV2RecallBridge['snapshot']>>, { reason: 'ready' }>['notes'][number]

function headAnchorText(head: SnapshotHead): string {
  const obs = head.observation
  return [
    head.note.content,
    head.note.state?.scope ?? '',
    ...(head.note.tags ?? []),
    obs?.title ?? '',
    obs?.app ?? '',
    ...(obs?.samples.flatMap(s => s.cited.length ? s.cited : [s.display]) ?? []),
  ].join(' ')
}

function isDistinctiveAnchor(token: string): boolean {
  if (/[\p{Script=Han}]{2,}/u.test(token)) return true
  if (token.length >= 9) return true
  if (token.length >= 6 && /[-_]/u.test(token)) return true
  return false
}

function lexicalAnchorOverlap(anchors: ReadonlySet<string>, head: SnapshotHead): { count: number; distinctive: boolean } {
  const headTokens = new Set([...observationTerms(headAnchorText(head)), ...terms(headAnchorText(head))])
  let count = 0
  let distinctive = false
  for (const token of anchors) {
    if (!headTokens.has(token)) continue
    count++
    if (isDistinctiveAnchor(token)) distinctive = true
  }
  return { count, distinctive }
}

async function verifyConversationGrounds(head: SnapshotHead, sessions: readonly ConversationSession[]): Promise<boolean> {
  if (!head.grounds.evidence.length) return false
  for (const ref of head.grounds.evidence) {
    const matching = sessions.filter(session => session.id === ref.sessionId)
    const message = matching[0]?.messages[ref.messageIndex]
    if (matching.length !== 1 || !message || typeof message.content !== 'string' || !eligibleConversationEvidence(message)
      || (await sourceRef(ref.sessionId, ref.messageIndex, message)).digest !== ref.digest) {
      return false
    }
  }
  return true
}

function recencyFactor(timestamp: number | undefined, nowMs: number): number {
  if (!isValidTimestamp(timestamp)) return 0.5
  const ageMs = Math.max(0, nowMs - timestamp)
  return Math.pow(0.5, ageMs / RECENCY_HALF_LIFE_MS)
}

function salienceWeight(kind: string, supersededByStateChange: boolean): number {
  if (supersededByStateChange) return 0.25
  if (kind === 'open-question') return 1.45
  if (kind === 'project-state' || kind === 'plan') return 1.3
  if (kind === 'preference') return 1.15
  return 1.0
}

export interface AutonomousMemoryOptions {
  readonly now?: () => number
  readonly recentReplySummary?: string
}

/**
 * Context- & Salience-Driven Note v2 activation for autonomous desktop/media opportunities.
 *
 * Design invariants:
 * - Strict anti-intrusion floor: unrelated Notes (even open-questions) are NEVER activated.
 * - Cross-modal: activates both verified conversation Notes and authorized observation Notes.
 * - Continuity-aware: inspects 1-hop STATE_CHANGE / CONTINUES / SUPPLEMENTS / ASSOCIATED_WITH
 *   relations so superseded earlier states are down-ranked in favor of the latest state.
 * - Strictly bounded: <= 2 compact Notes, <= 1500 chars, bounded async timeouts & AbortSignal.
 */
export async function prepareAutonomousNoteContext(
  bridge: NoteV2RecallBridge,
  sessions: readonly ConversationSession[],
  stimulus: AutonomousStimulus,
  situationText: string | undefined,
  enabled: () => boolean,
  observationAllowed: () => boolean,
  signal?: AbortSignal,
  options?: AutonomousMemoryOptions,
): Promise<AutonomousMemoryContext | undefined> {
  if (!enabled() || signal?.aborted) return undefined
  const cues = buildAutonomousMemoryQuery(stimulus, situationText)
  if (!cues) return undefined

  const snapshot = await boundedWithAbort(bridge.snapshot(), SNAPSHOT_TIMEOUT_MS, signal)
  if (snapshot?.reason !== 'ready' || !enabled() || signal?.aborted) return undefined

  const allowObs = observationAllowed()
  const pool = snapshot.notes.filter(head => {
    const { note, grounds, observation } = head
    if (note.status !== 'active' || !safeText(note.content)) return false
    if (note.subject === observationSubject) {
      return allowObs
        && grounds.evidence.some(isObservationRef)
        && !!observation && !!iso(observation.observedFrom) && !!iso(observation.observedThrough)
    }
    return grounds.evidence.every(ref => !isObservationRef(ref))
      && (note.basis === 'direct' && note.kind !== 'pattern' || !!note.uncertainty)
  })
  if (!pool.length) return undefined

  const byId = new Map(pool.map(head => [head.note.id, head]))
  const lexicalRanks = rankNoteHeads([...cues.anchors].join(' '), pool)
  const lexicalRankIndex = new Map(lexicalRanks.map((head, index) => [head.note.id, index]))

  // Optional hybrid BM25 + Embedding candidate discovery (supports cross-lingual activation).
  const hybrid = bridge.candidates
    ? await boundedWithAbort(bridge.candidates(cues.query, snapshot.version), CANDIDATES_TIMEOUT_MS, signal).catch(() => undefined)
    : undefined
  if (!enabled() || signal?.aborted) return undefined

  const vectorScores = new Map<string, number>()
  for (const item of hybrid?.candidates ?? []) {
    const head = byId.get(item.noteId)
    if (!head || head.note.version !== item.noteVersion) continue
    if (item.channels.includes('embedding')) {
      vectorScores.set(item.noteId, item.score)
    }
  }

  // Hard relevance floor: require either concrete lexical anchor overlap or a strong semantic vector hit.
  const matched: Array<{ head: SnapshotHead; baseScore: number; channels: string[] }> = []
  for (const head of pool) {
    const overlap = lexicalAnchorOverlap(cues.anchors, head)
    const lexicalQualified = overlap.count >= 2 || (overlap.count >= 1 && overlap.distinctive)
    const vectorScore = vectorScores.get(head.note.id) ?? 0
    const semanticQualified = vectorScore > 0
    if (!lexicalQualified && !semanticQualified) continue

    const rankPos = lexicalRankIndex.get(head.note.id)
    const lexicalComponent = lexicalQualified
      ? (Math.min(overlap.count, 3) * 0.45) + (overlap.distinctive ? 0.35 : 0) + (rankPos !== undefined ? 1 / (rankPos + 2) : 0)
      : 0
    const semanticComponent = semanticQualified ? 0.75 + Math.min(1, vectorScore * 10) : 0
    const channels = [
      ...(lexicalQualified ? ['lexical'] : []),
      ...(semanticQualified ? ['embedding'] : []),
    ]
    matched.push({ head, baseScore: lexicalComponent + semanticComponent, channels })
  }
  if (!matched.length) return undefined

  // Sort preliminary matches and inspect 1-hop relations on top 3 seeds to detect resolved STATE_CHANGE chains.
  matched.sort((a, b) => b.baseScore - a.baseScore)
  const seedIds = matched.slice(0, 3).map(entry => entry.head.note.id)
  const graph = bridge.neighbors
    ? await boundedWithAbort(bridge.neighbors(seedIds, snapshot.version, true, false), NEIGHBORS_TIMEOUT_MS, signal).catch(() => undefined)
    : undefined
  if (!enabled() || signal?.aborted) return undefined

  const activeRelations = (graph?.relations ?? []).filter(rel =>
    rel.status === 'active'
    && byId.get(rel.from)?.note.version === rel.fromVersion
    && byId.get(rel.to)?.note.version === rel.toVersion,
  )

  // If a matched Note has an outgoing STATE_CHANGE to a newer active Note, include that newer Note as a continuity candidate.
  const matchedIds = new Set(matched.map(entry => entry.head.note.id))
  for (const rel of activeRelations) {
    if (rel.type !== 'STATE_CHANGE' && rel.type !== 'CONTINUES' && rel.type !== 'SUPPLEMENTS') continue
    if (matchedIds.has(rel.from) && !matchedIds.has(rel.to)) {
      const successor = byId.get(rel.to)
      const parent = matched.find(entry => entry.head.note.id === rel.from)
      if (successor && parent) {
        matched.push({
          head: successor,
          baseScore: parent.baseScore * (rel.type === 'STATE_CHANGE' ? 1.15 : 0.9),
          channels: [...parent.channels, 'relation'],
        })
        matchedIds.add(rel.to)
      }
    }
  }

  const nowMs = options?.now ? options.now() : Date.now()
  const scored = matched.map(entry => {
    const { head, baseScore, channels } = entry
    const superseded = activeRelations.some(rel => rel.type === 'STATE_CHANGE' && rel.from === head.note.id)
    const timestamp = head.observation?.observedThrough ?? head.note.createdAt
    const recency = 0.65 + 0.35 * recencyFactor(timestamp, nowMs)
    const groundingBoost = head.note.basis === 'direct' ? 1.2 : 1.0
    const score = baseScore * salienceWeight(head.note.kind, superseded) * groundingBoost * recency
    return { head, score, superseded, channels, timestamp }
  }).sort((a, b) => b.score - a.score)

  // Verify original conversation sources and pack at most 2 compact Notes within MAX_MEMORY_CHARS.
  const packed: Array<Record<string, unknown>> = []
  let usesDesktop = false
  const seenContent = new Set<string>()
  for (const entry of scored) {
    if (packed.length >= MAX_MEMORY_NOTES) break
    const { head, superseded, timestamp } = entry
    const isObs = head.note.subject === observationSubject
    if (isObs && !observationAllowed()) continue
    if (!isObs && !(await verifyConversationGrounds(head, sessions))) continue
    const norm = head.note.content.trim().toLowerCase()
    if (seenContent.has(norm)) continue

    // Attach at most one concise 1-hop relation cue (prefer STATE_CHANGE / CONTINUES).
    const rel = activeRelations.find(r =>
      (r.from === head.note.id || r.to === head.note.id)
      && ['STATE_CHANGE', 'CONTINUES', 'SUPPLEMENTS', 'ASSOCIATED_WITH'].includes(r.type),
    )
    const otherHead = rel ? byId.get(rel.from === head.note.id ? rel.to : rel.from) : undefined
    const item: Record<string, unknown> = {
      kind: head.note.kind,
      source: isObs
        ? (head.observation?.kind === 'media-playback' ? 'past-media-observation' : 'past-desktop-observation')
        : 'past-conversation',
      content: head.note.content.slice(0, 280),
      ...(head.note.uncertainty ? { uncertainty: head.note.uncertainty.slice(0, 180) } : {}),
      ...(iso(timestamp) ? { recordedAt: iso(timestamp) } : {}),
      ...(superseded ? { statusHint: 'superseded-by-later-note' } : {}),
      ...(isObs && head.observation ? { display: { app: head.observation.app, title: head.observation.title.slice(0, 80) } } : {}),
      ...(rel && otherHead ? {
        relation: {
          type: rel.type,
          direction: rel.from === head.note.id ? 'followed-by' : 'follows',
          note: otherHead.note.content.slice(0, 160),
        },
      } : {}),
    }

    const candidateJson = JSON.stringify([...packed, item])
    if (candidateJson.length > MAX_MEMORY_CHARS) continue
    packed.push(item)
    seenContent.add(norm)
    if (isObs) usesDesktop = true
  }

  if (!packed.length) return undefined
  const content = JSON.stringify(packed)
  const snapshotVersion = snapshot.version
  return {
    content,
    ...(usesDesktop ? { usesDesktop: true } : {}),
    async isCurrent() {
      if (!enabled() || signal?.aborted) return false
      if (usesDesktop && !observationAllowed()) return false
      return await boundedWithAbort(bridge.current(snapshotVersion), CURRENT_TIMEOUT_MS, signal) === true
        && enabled() && !signal?.aborted && (!usesDesktop || observationAllowed())
    },
  }
}
