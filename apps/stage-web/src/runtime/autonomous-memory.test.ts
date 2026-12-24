import { describe, expect, it, vi } from 'vitest'
import { createAutonomousStimulus } from '@aisling/core'
import type { ConversationSession } from '../conversation/conversation-store'
import { sourceRef } from './formation-evidence'
import type { NoteV2RecallBridge } from './note-v2-recall'
import { buildAutonomousMemoryQuery, prepareAutonomousNoteContext } from './autonomous-memory'

async function makeFixtures() {
  const now = Date.UTC(2026, 11, 17, 10, 0, 0)
  const day1 = now - 20 * 60 * 60_000
  const day1Later = now - 16 * 60 * 60_000
  const sessions: ConversationSession[] = [
    {
      id: 'sess-day1',
      title: 'Atlas Debug',
      createdAt: day1,
      updatedAt: day1Later,
      messages: [
        { role: 'user', content: '我正在修 AtlasTileExporter 的 map-index missing 报错，一直卡住。', createdAt: day1 },
        { role: 'user', content: '昨天测的 ShaderCache 编译太慢的问题已经通过预热脚本修好了。', createdAt: day1Later },
        { role: 'user', content: '最近晚上写代码很喜欢听 Luna Drift 的 Midnight Echo。', createdAt: day1 },
      ],
    },
  ]
  const refAtlas = await sourceRef('sess-day1', 0, sessions[0]!.messages[0]!)
  const refShaderResolved = await sourceRef('sess-day1', 1, sessions[0]!.messages[1]!)
  const refMusic = await sourceRef('sess-day1', 2, sessions[0]!.messages[2]!)
  const obsRef = { sessionId: 'desktop-observation-11111111-1111-4111-8111-111111111111', messageIndex: 1, digest: 'a'.repeat(64) }

  const notes: Extract<Awaited<ReturnType<NoteV2RecallBridge['snapshot']>>, { reason: 'ready' }>['notes'] = [
    {
      note: {
        id: 'note-atlas-open',
        version: 1,
        status: 'active',
        kind: 'open-question',
        basis: 'direct',
        subject: 'user',
        content: '用户表示正在修复 AtlasTileExporter 的 map-index missing 报错，尚未解决。',
        uncertainty: '',
        eventTime: null,
        tags: ['AtlasTileExporter', 'map-index'],
        createdAt: day1,
      },
      grounds: { evidence: [refAtlas] },
    },
    {
      note: {
        id: 'note-shader-old',
        version: 1,
        status: 'active',
        kind: 'open-question',
        basis: 'direct',
        subject: 'user',
        content: '用户报告 ShaderCache 编译速度过慢。',
        uncertainty: '',
        eventTime: null,
        tags: ['ShaderCache'],
        createdAt: day1 - 4 * 60 * 60_000,
      },
      grounds: { evidence: [refShaderResolved] },
    },
    {
      note: {
        id: 'note-shader-fixed',
        version: 1,
        status: 'active',
        kind: 'project-state',
        basis: 'direct',
        subject: 'user',
        content: '用户确认 ShaderCache 编译慢的问题已通过预热脚本修复。',
        uncertainty: '',
        eventTime: null,
        tags: ['ShaderCache', '预热脚本'],
        createdAt: day1Later,
      },
      grounds: { evidence: [refShaderResolved] },
    },
    {
      note: {
        id: 'note-music-pref',
        version: 1,
        status: 'active',
        kind: 'preference',
        basis: 'direct',
        subject: 'user',
        content: '用户表示晚上写代码喜欢听 Luna Drift 的 Midnight Echo。',
        uncertainty: '',
        eventTime: null,
        tags: ['Luna Drift', 'Midnight Echo'],
        createdAt: day1,
      },
      grounds: { evidence: [refMusic] },
    },
    {
      note: {
        id: 'note-obs-atlas',
        version: 1,
        status: 'active',
        kind: 'event',
        basis: 'inferred',
        subject: 'desktop-display',
        content: 'VS Code 窗口显示 AtlasTileExporter 构建日志报 map-index missing 错误。',
        uncertainty: 'Supported by separate display readings.',
        eventTime: null,
        tags: ['AtlasTileExporter'],
        createdAt: day1 + 60_000,
      },
      grounds: { evidence: [obsRef] },
      observation: {
        app: 'Code',
        title: 'AtlasTileExporter.ts',
        kind: 'foreground-window',
        endedBy: 'window-changed',
        reports: [],
        samples: [{ firstReadAt: day1, lastReadAt: day1 + 5000, count: 2, display: 'AtlasTileExporter error: map-index missing', cited: ['AtlasTileExporter error: map-index missing'] }],
        observedFrom: day1,
        observedThrough: day1 + 5000,
      },
    },
  ]

  let versionCurrent = true
  const bridge: NoteV2RecallBridge = {
    snapshot: vi.fn(async () => ({ reason: 'ready' as const, version: 'v1', notes })),
    current: vi.fn(async () => versionCurrent),
    neighbors: vi.fn(async ids => {
      if (ids.includes('note-shader-old') || ids.includes('note-shader-fixed')) {
        return {
          notes: [],
          relations: [{
            key: 'rel-shader',
            operationId: 'op-shader',
            action: 'LINK' as const,
            type: 'STATE_CHANGE' as const,
            from: 'note-shader-old',
            to: 'note-shader-fixed',
            fromVersion: 1,
            toVersion: 1,
            status: 'active' as const,
            order: 'event' as const,
            basis: 'direct' as const,
            method: 'semantic' as const,
            reason: 'User reported ShaderCache issue resolved',
            uncertainty: '',
            scope: 'ShaderCache',
            createdAt: day1Later,
            endedAt: null,
            sources: { evidence: [refShaderResolved] },
          }],
        }
      }
      return { notes: [], relations: [] }
    }),
  }

  return { now, sessions, bridge, setVersionCurrent: (v: boolean) => { versionCurrent = v } }
}

describe('prepareAutonomousNoteContext (R2 Context- & Salience-Driven Activation)', () => {
  it('activates relevant cross-modal conversation + observation Notes when user reopens a project window', async () => {
    const { now, sessions, bridge } = await makeFixtures()
    const stimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground',
        change: 'appeared',
        id: 'c1',
        objectId: 'o1',
        snapshot: { capturedAt: now, targetHwnd: '10', sequence: 1 },
        target: { app: 'Code', title: 'AtlasTileExporter.ts - aisling', text: 'Build failed: map-index missing in export pipeline' },
      },
    })

    const ctx = await prepareAutonomousNoteContext(bridge, sessions, stimulus, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    expect(ctx?.usesDesktop).toBe(true)
    const items = JSON.parse(ctx!.content)
    expect(items).toHaveLength(2)
    expect(items[0].kind).toBe('open-question')
    expect(items[0].content).toContain('AtlasTileExporter')
    expect(items.some((item: { source: string }) => item.source === 'past-desktop-observation')).toBe(true)
    expect(await ctx!.isCurrent()).toBe(true)
  })

  it('returns undefined (zero intrusion) for unrelated desktop windows even when open-questions exist', async () => {
    const { now, sessions, bridge } = await makeFixtures()
    const stimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground',
        change: 'appeared',
        id: 'c2',
        objectId: 'o2',
        snapshot: { capturedAt: now, targetHwnd: '11', sequence: 2 },
        target: { app: 'Edge', title: 'Weather Forecast - Tokyo', text: 'Sunny 14C humidity 42% light wind' },
      },
    })

    const ctx = await prepareAutonomousNoteContext(bridge, sessions, stimulus, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeUndefined()
  })

  it('promotes the latest STATE_CHANGE note and down-ranks superseded open-questions', async () => {
    const { now, sessions, bridge } = await makeFixtures()
    const stimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground',
        change: 'appeared',
        id: 'c3',
        objectId: 'o3',
        snapshot: { capturedAt: now, targetHwnd: '12', sequence: 3 },
        target: { app: 'Code', title: 'ShaderCache.cpp', text: 'ShaderCache warmup pipeline initialized' },
      },
    })

    const ctx = await prepareAutonomousNoteContext(bridge, sessions, stimulus, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    const items = JSON.parse(ctx!.content)
    // Latest resolved STATE_CHANGE note must rank first so the model does not nag about the superseded issue.
    expect(items[0].content).toContain('已通过预热脚本修复')
    expect(items[0].relation).toMatchObject({ type: 'STATE_CHANGE', direction: 'follows' })
  })

  it('fences observation Notes when observationAllowed is false while keeping conversation Notes', async () => {
    const { now, sessions, bridge } = await makeFixtures()
    const stimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground',
        change: 'appeared',
        id: 'c4',
        objectId: 'o4',
        snapshot: { capturedAt: now, targetHwnd: '10', sequence: 4 },
        target: { app: 'Code', title: 'AtlasTileExporter.ts', text: 'map-index missing' },
      },
    })

    const ctx = await prepareAutonomousNoteContext(bridge, sessions, stimulus, undefined, () => true, () => false, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    expect(ctx?.usesDesktop).toBeUndefined()
    const items = JSON.parse(ctx!.content)
    expect(items).toHaveLength(1)
    expect(items[0].source).toBe('past-conversation')
  })

  it('activates cross-lingual Notes via hybrid embedding candidates when lexical tokens do not overlap', async () => {
    const { now, sessions, bridge } = await makeFixtures()
    bridge.candidates = vi.fn(async () => ({
      complete: true,
      vectorStatus: 'incremental',
      candidates: [{ noteId: 'note-music-pref', noteVersion: 1, channels: ['embedding'], score: 0.015 }],
    }))
    const stimulus = createAutonomousStimulus({
      candidate: {
        source: 'media',
        change: 'appeared',
        id: 'c5',
        objectId: 'o5',
        snapshot: { capturedAt: now, targetHwnd: '', sequence: 5 },
        target: { app: 'cloudmusic', title: '午夜回声', artist: '月影漂流' },
      },
    })

    const ctx = await prepareAutonomousNoteContext(bridge, sessions, stimulus, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    const items = JSON.parse(ctx!.content)
    expect(items[0].content).toContain('Midnight Echo')
  })

  it('returns undefined for pure boilerplate windows and respects revocation in isCurrent()', async () => {
    const { now, sessions, bridge, setVersionCurrent } = await makeFixtures()
    const boilerplate = createAutonomousStimulus({
      candidate: {
        source: 'foreground',
        change: 'appeared',
        id: 'c6',
        objectId: 'o6',
        snapshot: { capturedAt: now, targetHwnd: '13', sequence: 6 },
        target: { app: 'Explorer', title: 'Untitled', text: 'File Edit View Window' },
      },
    })
    expect(buildAutonomousMemoryQuery(boilerplate)).toBeUndefined()

    const media = createAutonomousStimulus({
      candidate: {
        source: 'media',
        change: 'appeared',
        id: 'c7',
        objectId: 'o7',
        snapshot: { capturedAt: now, targetHwnd: '', sequence: 7 },
        target: { app: 'Spotify', title: 'Midnight Echo', artist: 'Luna Drift' },
      },
    })
    const ctx = await prepareAutonomousNoteContext(bridge, sessions, media, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    setVersionCurrent(false)
    expect(await ctx!.isCurrent()).toBe(false)
  })

  it('sanitizes 7+ digit crash/exit codes instead of dropping the window, while blocking password/secret windows', async () => {
    const { now, sessions, bridge } = await makeFixtures()
    const crashStimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground', change: 'appeared', id: 'c8', objectId: 'o8',
        snapshot: { capturedAt: now, targetHwnd: '14', sequence: 8 },
        target: { app: 'WindowsTerminal', title: 'AtlasTileExporter build', text: 'Exited with code 3221225477: map-index missing' },
      },
    })
    const ctx = await prepareAutonomousNoteContext(bridge, sessions, crashStimulus, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    expect(JSON.parse(ctx!.content)[0].content).toContain('AtlasTileExporter')

    const secretStimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground', change: 'appeared', id: 'c9', objectId: 'o9',
        snapshot: { capturedAt: now, targetHwnd: '15', sequence: 9 },
        target: { app: '1Password', title: 'AtlasTileExporter Master Password', text: 'Enter password to unlock' },
      },
    })
    expect(buildAutonomousMemoryQuery(secretStimulus)).toBeUndefined()

    // A single generic 6-letter programming word ("worker") must not falsely activate an unrelated Note.
    const webWorkerStimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground', change: 'appeared', id: 'c10', objectId: 'o10',
        snapshot: { capturedAt: now, targetHwnd: '16', sequence: 10 },
        target: { app: 'Chrome', title: 'Web Worker API - MDN Web Docs', text: 'A Web Worker runs a script in a background thread.' },
      },
    })
    expect(await prepareAutonomousNoteContext(bridge, sessions, webWorkerStimulus, undefined, () => true, () => true, undefined, { now: () => now })).toBeUndefined()
  })

  it('down-ranks superseded observation Notes along cross-modal STATE_CHANGE chains in favor of the latest observation', async () => {
    const now = Date.UTC(2026, 11, 17, 14, 0)
    const obsErrRef = { sessionId: 'desktop-observation-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', messageIndex: 1, digest: 'e'.repeat(64) }
    const obsOkRef = { sessionId: 'desktop-observation-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', messageIndex: 1, digest: 'f'.repeat(64) }
    const obsErr = {
      note: {
        id: 'obs-vite-err', version: 1, status: 'active' as const, createdAt: now - 7_200_000,
        content: 'VS Code 显示 Atlas Vite 构建失败：缺少 map-index。',
        subject: 'desktop-display', kind: 'project-state' as const, basis: 'inferred' as const, eventTime: null,
        uncertainty: 'Observed in 1 foreground display sample.', tags: ['Atlas', 'Vite'],
      },
      grounds: { evidence: [obsErrRef] },
      observation: {
        app: 'Code.exe', title: 'Atlas — build', kind: 'foreground-window' as const, endedBy: 'interactive',
        reports: [], samples: [{ firstReadAt: now - 7_200_000, lastReadAt: now - 7_200_000, count: 1, display: 'Atlas Vite build failed: map-index', cited: ['Atlas Vite build failed: map-index'] }],
        observedFrom: now - 7_200_000, observedThrough: now - 7_200_000, formedAt: now - 7_100_000,
      },
    }
    const obsOk = {
      note: {
        id: 'obs-vite-ok', version: 1, status: 'active' as const, createdAt: now - 3_600_000,
        content: 'VS Code 显示 Atlas Vite 构建在 1.8s 内成功。',
        subject: 'desktop-display', kind: 'project-state' as const, basis: 'inferred' as const, eventTime: null,
        uncertainty: 'Observed in 1 foreground display sample.', tags: ['Atlas', 'Vite'],
      },
      grounds: { evidence: [obsOkRef] },
      observation: {
        app: 'Code.exe', title: 'Atlas — build', kind: 'foreground-window' as const, endedBy: 'interactive',
        reports: [], samples: [{ firstReadAt: now - 3_600_000, lastReadAt: now - 3_600_000, count: 1, display: 'Atlas Vite build succeeded in 1.8s', cited: ['Atlas Vite build succeeded in 1.8s'] }],
        observedFrom: now - 3_600_000, observedThrough: now - 3_600_000, formedAt: now - 3_500_000,
      },
    }
    const bridge: NoteV2RecallBridge = {
      snapshot: vi.fn(async () => ({ reason: 'ready' as const, version: 'obs-chain-v1', notes: [obsErr, obsOk] })),
      current: vi.fn(async () => true),
      neighbors: vi.fn(async () => ({
        notes: [obsErr, obsOk],
        relations: [{
          key: 'obs-sc-1', operationId: 'op-obs-sc-1', action: 'LINK' as const, from: 'obs-vite-err', to: 'obs-vite-ok', fromVersion: 1, toVersion: 1,
          type: 'STATE_CHANGE' as const, scope: 'Atlas Vite 构建结果', method: 'semantic' as const,
          basis: 'inferred' as const, order: 'report' as const,
          reason: '构建状态从失败变为 1.8s 内成功。', uncertainty: '仅反映观测先后。',
          status: 'active' as const, createdAt: now - 3_500_000, endedAt: null, sources: { evidence: [obsErrRef, obsOkRef] },
        }],
      })),
    }
    const stimulus = createAutonomousStimulus({
      candidate: {
        source: 'foreground', change: 'appeared', id: 'c11', objectId: 'o11',
        snapshot: { capturedAt: now, targetHwnd: '17', sequence: 11 },
        target: { app: 'Code.exe', title: 'Atlas — export.ts', text: 'Atlas Vite build map-index workspace open' },
      },
    })
    const ctx = await prepareAutonomousNoteContext(bridge, [], stimulus, undefined, () => true, () => true, undefined, { now: () => now })
    expect(ctx).toBeDefined()
    expect(ctx?.usesDesktop).toBe(true)
    const items = JSON.parse(ctx!.content)
    expect(items[0].content).toContain('1.8s 内成功')
    expect(items[0].relation).toMatchObject({ type: 'STATE_CHANGE', direction: 'follows' })
    const errItem = items.find((item: { content: string }) => item.content.includes('构建失败'))
    if (errItem) expect(errItem.statusHint).toBe('superseded-by-later-note')
  })
})
