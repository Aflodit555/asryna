import type { ChatMessage } from '@aisling/core'
import type { EvidenceRef, NoteV2 } from './memory-database/store'
import type { NoteFormationContext, OperationProposal } from './note-formation-contract.mjs'

export type ObservationGrant = NonNullable<import('@aisling/core').PlatformConfig['memory']['observation']>
export type ObservationEvidenceRef = EvidenceRef & { sessionId: `desktop-observation-${string}` }
export type ObservedState = { value: string; firstAt: number; lastAt: number; firstSequence: number; lastSequence: number; count: number; activeMs?: number }
export type RawObservationSource = { kind: 'foreground-window' | 'media-playback' | 'desktop-window'; app: string; title: string; field?: string;
  states: ObservedState[]; replayed?: boolean; sameArtistSequence?: boolean; endedBy?: 'window-changed' | 'sampling-gap' | 'interactive'; compacted?: false }
export type CompactedObservationSource = { compacted: true; kind: 'foreground-window' | 'media-playback' | 'desktop-window'; app: string; title: string; field?: string;
  endedBy?: 'window-changed' | 'sampling-gap' | 'interactive'; observedFrom: number; observedThrough: number;
  rawDigest: string; summary: string; citedLines: Record<string, string>; wholeEvidence?: string }
export type ObservationSource = RawObservationSource | CompactedObservationSource
export function observationFirstAt(row: { compacted?: boolean; observedFrom?: number; states?: { firstAt: number }[] }): number
export function observationLastAt(row: { compacted?: boolean; observedThrough?: number; states?: { lastAt: number }[] }): number
type Ground = { ref: EvidenceRef; text: string; at?: number; display?: { kind: string; app: string; title: string } }
export type ObservationFormationSource = { ref: ObservationEvidenceRef; source: RawObservationSource; reports: Ground[];
  candidates: Array<{ note: NoteV2; grounds: Ground[]; observedAt?: { from: number; through: number } }> }
export const observationSubject: 'desktop-display'
export const observationKey: string
export const observationRetentionMs: number
export const observationLimit: number
export const observationPendingLimit: number
export const observationEvictHeadroom: number
export const observationGapMs: number
export const observationIntervalMs: number
export function observationTerms(text: string): string[]
export function isObservationRef(ref: unknown): ref is ObservationEvidenceRef
export function isObservationId(id: unknown): boolean
export function observationLine(row: ObservationSource, position: number): { sampleIndex: number; lineIndex: number; text: string } | undefined
export function observationGrant(value: unknown, recipient: string | undefined): ObservationGrant | undefined
export function observationField(value: unknown, max: number): string | undefined
export function normalizeMediaApp(raw: unknown): string
export function mediaObservationParts(app: string, title: string, artist?: string): [string, string, string, string]
export function mediaObservationValue(app: string, title: string, artist?: string): string | undefined
export function observationText(value: unknown): string | undefined
export function isAislingMirrorObservation(sample: { app?: unknown; title?: unknown; text?: unknown } | undefined, mirrorVault?: string): boolean
export function isTransientObservationSurface(sample: { app?: unknown; title?: unknown; text?: unknown } | undefined, options?: { interactive?: boolean }): boolean
export function validObservation(row: unknown): boolean
export function validObservationMeaning(note: unknown, sources: unknown[]): boolean
export function observationContext(ref: ObservationEvidenceRef, source: RawObservationSource, reports?: Ground[],
  candidates?: ObservationFormationSource['candidates']): NoteFormationContext
export function observationPrompt(observation: ObservationFormationSource): ChatMessage[]
export function observationProposals(raw: string, observation: ObservationFormationSource, allowLegacy?: boolean): OperationProposal[]
