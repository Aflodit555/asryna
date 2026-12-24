import { expect, it, vi } from 'vitest'
import type { ConversationSession } from '../conversation/conversation-store'
import { sourceRef } from './formation-evidence'
import { prepareNoteV2Recall, type NoteV2RecallBridge } from './note-v2-recall'
import type { NoteRelation, NoteV2 } from '../../../stage-desktop/memory-database/store'

it('merges semantic hits without lexical overlap and projects bounded two-hop navigation with irrelevant branches pruned', async () => {
  const texts=['Memory Organization 形成认识。','Agent 选择自主行动。','Live2D 表达角色意图。','午后天气晴朗。']
  const sessions: ConversationSession[]=texts.map((content,i)=>({id:'lateral-'+i,title:'test',createdAt:1,updatedAt:1,messages:[{role:'user',content,createdAt:1}]}))
  const refs=await Promise.all(sessions.map(session=>sourceRef(session.id,0,session.messages[0]!)))
  const notes=texts.map((content,i)=>({note:{id:'n'+i,version:1,status:'active',createdAt:1,content,subject:'profile-user',kind:'fact',basis:'direct',eventTime:null,tags:[]} as NoteV2,grounds:{evidence:[refs[i]!]}}))
  const pairs=[[0,1,'Memory Organization 的认识决策与 Agent 的行动选择共同讨论自主性。'],[1,2,'行动选择可通过角色意图表达呈现。'],[0,3,'午后天气与晴朗。']] as const
  const relations:NoteRelation[]=pairs.map(([a,b,reason],i)=>({action:'LINK',operationId:'op'+i,key:'key'+i,from:'n'+a,to:'n'+b,fromVersion:1,toVersion:1,
    type:'ASSOCIATED_WITH',reason,basis:'inferred',order:'unknown',uncertainty:'导航线索，不是事实证明。',sources:{evidence:[refs[a]!,refs[b]!]},status:'active',createdAt:1,endedAt:null}))
  const bridge:NoteV2RecallBridge={snapshot:async()=>({reason:'ready',version:'v',notes}),current:async()=>true,
    candidates:async()=>({complete:true,vectorStatus:'incremental',candidates:[{noteId:'n0',noteVersion:1,channels:['embedding'],score:.016}]}),
    neighbors:async()=>({notes,relations,paths:[{noteId:'n1',steps:[{from:'n0',to:'n1',type:'ASSOCIATED_WITH',reason:relations[0]!.reason}]},
      {noteId:'n2',steps:[{from:'n0',to:'n1',type:'ASSOCIATED_WITH',reason:relations[0]!.reason},{from:'n1',to:'n2',type:'ASSOCIATED_WITH',reason:relations[1]!.reason}]}]})}
  const recall=await prepareNoteV2Recall(bridge,sessions,'query','Memory Organization 与之前的设计有什么联系？',()=>true,()=>{})
  const result=recall!.select(null,items=>items.length<=3&&items.join(',').length<=2000).map(s=>JSON.parse(s))
  expect(result).toHaveLength(3)
  expect(result[0].content).toBe(texts[0]);expect(result.some(item=>item.content===texts[3])).toBe(false)
  expect(result.find(item=>item.content===texts[2]).retrieval.path).toHaveLength(2)
  expect(result.find(item=>item.content===texts[2]).retrieval.uncertainty).toContain('不是事实证明')
  bridge.candidates=async()=>({complete:true,vectorStatus:'incremental',candidates:[{noteId:'n1',noteVersion:1,channels:['embedding'],score:.016}]})
  const semantic=await prepareNoteV2Recall(bridge,sessions,'query','智能体何时自行采取措施',()=>true,()=>{})
  expect(JSON.parse(semantic!.select(null,()=>true)[0]!).content).toBe(texts[1])
  bridge.candidates=async()=>{throw new Error('offline')}
  const fallback=await prepareNoteV2Recall(bridge,sessions,'query','Memory Organization',()=>true,()=>{})
  expect(fallback!.select(null,()=>true).length).toBeGreaterThan(0)
})

it('retrieves topical patterns, preserves uncertainty and excludes raw duplicates and stale sources', async () => {
  const make = (id: string, content: string): ConversationSession => ({
    id, title: id, createdAt: 1, updatedAt: 1, messages: [{ role: 'user', content, createdAt: 2 }],
  })
  const sessions = [make('one', '纸舟实验一中总是先验证导出。'), make('two', '纸舟实验二中也是先验证导出。'),
    make('three', '纸舟安排了下一次检验。')]
  const refs = await Promise.all(sessions.map(session => sourceRef(session.id, 0, session.messages[0]!)))
  const base = { subject: 'profile-user', createdAt: 3, status: 'active' as const, version: 1, eventTime: null, tags: ['纸舟'] }
  const bridge: NoteV2RecallBridge = {
    snapshot: vi.fn<NoteV2RecallBridge['snapshot']>(async () => ({ reason: 'ready', version: 'snapshot', notes: [
      { note: { ...base, id: 'direct', kind: 'fact', basis: 'direct', content: sessions[0]!.messages[0]!.content! },
        grounds: { evidence: [refs[0]!] } },
      { note: { ...base, id: 'pattern', kind: 'pattern', basis: 'inferred', uncertainty: '只观察到两次。', content: '两次实验均先验证导出。' },
        grounds: { evidence: refs.slice(0, 2) } },
      { note: { ...base, id: 'overlap', kind: 'event', basis: 'direct', content: '纸舟实验记录了验证导出。' },
        grounds: { evidence: [refs[1]!] } },
      { note: { ...base, id: 'novel', kind: 'project-state', basis: 'direct', content: '下一次检验已安排。' },
        grounds: { evidence: [refs[2]!] } },
      { note: { ...base, id: 'stale', kind: 'fact', basis: 'direct', content: '纸舟无效摘要。' },
        grounds: { evidence: [{ ...refs[0]!, digest: '0'.repeat(64) }] } },
    ] })),
    current: vi.fn(async () => false),
  }
  const used = vi.fn()
  const snapshot = await prepareNoteV2Recall(bridge, sessions, 'current', '纸舟实验有什么共性？', () => true, used)
  expect(snapshot).toBeDefined()
  const raw = JSON.stringify([sessions[0]!.messages[0]])
  const selected = snapshot!.select(raw, items => items.length <= 2)
  expect(selected).toHaveLength(2)
  expect(JSON.parse(selected[1]!).content).toBe('下一次检验已安排。')
  expect(JSON.parse(selected[0]!)).toMatchObject({
    kind: 'pattern', uncertainty: '只观察到两次。', eventTime: null, storedAt: '1970-01-01T00:00:00.003Z',
  })
  expect(selected[0]).not.toContain('digest')
  expect(used).toHaveBeenCalledOnce()
  expect(await snapshot!.current()).toBe(false)
  expect(bridge.current).toHaveBeenCalledWith('snapshot')
})

it('expands one hop beyond lexical matches, preserves report uncertainty and rejects stale graph evidence', async () => {
  const sessions: ConversationSession[] = ['我开始练习钢琴。', '我现在暂停练习钢琴。'].map((content, i) => ({
    id: 'graph-' + i, title: 'test', createdAt: i + 1, updatedAt: i + 1, messages: [{ role: 'user', content, createdAt: i + 1 }],
  }))
  const refs = await Promise.all(sessions.map(session => sourceRef(session.id, 0, session.messages[0]!)))
  const notes = sessions.map((session, i) => ({
    note: { id: 'note-' + i, version: 1, createdAt: i + 1, status: 'active', subject: 'profile-user',
      kind: 'event', basis: 'direct', eventTime: null, tags: [], content: i ? '这段练习暂时放下。' : session.messages[0]!.content,
      state: { scope: '练习钢琴', value: i ? '暂停' : '开始' } } as NoteV2,
    grounds: { evidence: [refs[i]!] },
  }))
  const relation: NoteRelation = { operationId: 'link', action: 'LINK', key: 'key', from: 'note-0', to: 'note-1',
    fromVersion: 1, toVersion: 1, type: 'STATE_CHANGE', basis: 'inferred', order: 'report', uncertainty: '仅知报告先后。',
    reason: '原始状态报告', sources: { evidence: refs }, status: 'active', createdAt: 3, endedAt: null }
  const bridge: NoteV2RecallBridge = {
    snapshot: async () => ({ reason: 'ready', version: 'graph-version', notes }), current: async () => true,
    neighbors: vi.fn(async () => ({ notes, relations: [relation] })),
  }
  const prepared = await prepareNoteV2Recall(bridge, sessions, 'current', '钢琴', () => true, () => {})
  const selected = prepared!.select(null, () => true).map(item => JSON.parse(item))
  expect(selected).toHaveLength(2)
  expect(selected[1].content).toBe('这段练习暂时放下。')
  expect(selected[1].relations[0]).toMatchObject({ direction: 'earlier', basis: 'inferred', order: 'report' })
  relation.toVersion = 2
  const stale = await prepareNoteV2Recall(bridge, sessions, 'current', '钢琴', () => true, () => {})
  expect(stale!.select(null, () => true)).toHaveLength(1)
  relation.toVersion = 1
  sessions[1]!.messages[0] = { ...sessions[1]!.messages[0]!, content: '原始证据已修改。' }
  const changed = await prepareNoteV2Recall(bridge, sessions, 'current', '钢琴', () => true, () => {})
  expect(changed!.select(null, () => true).map(item => JSON.parse(item))).toEqual([
    expect.not.objectContaining({ relations: expect.anything() }),
  ])
})

it('uses event evolution for current and historical queries without losing direct topical evidence', async () => {
  const texts = ['我开始练习钢琴。', '我暂停钢琴练习。', '我恢复训练。']
  const sessions: ConversationSession[] = texts.map((content, i) => ({ id: 'evolution-' + i, title: 'test',
    createdAt: 4 - i, updatedAt: 4 - i, messages: [{ role: 'user', content, createdAt: 4 - i }] }))
  const refs = await Promise.all(sessions.map(session => sourceRef(session.id, 0, session.messages[0]!)))
  const notes = texts.map((content, i) => ({ note: { id: 'step-' + i, version: 1, createdAt: 4 - i, status: 'active',
    subject: 'profile-user', kind: 'event', basis: 'direct', content, eventTime: { kind: 'date', date: `2026-0${i + 1}-01` }, tags: [] } as NoteV2,
    grounds: { evidence: [refs[i]!] } }))
  const relations: NoteRelation[] = [0, 1].map(i => ({ action: 'LINK', operationId: 'operation-' + i, key: 'link-' + i,
    from: 'step-' + i, to: 'step-' + (i + 1), fromVersion: 1, toVersion: 1, type: 'STATE_CHANGE', order: 'event',
    basis: 'inferred', uncertainty: '只表示事件顺序。', reason: '独立原始经历', sources: { evidence: refs.slice(i, i + 2) },
    status: 'active', createdAt: 5, endedAt: null }))
  const bridge: NoteV2RecallBridge = { snapshot: async () => ({ reason: 'ready', version: 'v', notes }), current: async () => true,
    neighbors: vi.fn(async () => ({ notes, relations })) }
  const fits = (items: readonly string[]) => items.length <= 3 && items.join(',').length <= 2000
  const current = await prepareNoteV2Recall(bridge, sessions, 'query', '我现在还在练钢琴吗？', () => true, () => {})
  const selected = current!.select(null, fits).map(text => JSON.parse(text))
  expect(selected[0].content).toBe(texts[2])
  expect(selected[0].evolution).toMatchObject({ role: 'latest-known-report', order: 'event' })
  expect(selected.some(note => note.content.includes('钢琴'))).toBe(true)
  const compact = current!.select(null, items => items.length <= 2 && items.join(',').length <= 900).map(text => JSON.parse(text))
  expect(compact.some(note => note.evolution?.role === 'latest-known-report')).toBe(true)
  const historical = await prepareNoteV2Recall(bridge, sessions, 'query', '我学钢琴的事后来怎么样了？', () => true, () => {})
  expect(historical!.select(null, fits).map(text => JSON.parse(text).content)).toEqual(texts)
  const tight = current!.select(null, items => items.length <= 1 && items.join(',').length <= 400).map(text => JSON.parse(text))
  expect(tight).toHaveLength(1)
  expect(tight[0].content).toContain('钢琴')
  expect(tight[0].relations).toBeUndefined()
  relations[0]!.type = 'CONFLICTS'; relations[0]!.order = 'unknown'
  const conflict = await prepareNoteV2Recall(bridge, sessions, 'query', '我现在还在练钢琴吗？', () => true, () => {})
  expect(conflict!.select(null, fits).map(text => JSON.parse(text)).filter(note => note.content !== texts[2])
    .every(note => note.evolution.role === 'unresolved')).toBe(true)
})

it('recalls a source-checked prior Revision for correction questions and drops it on source edits', async () => {
  const sessions: ConversationSession[] = ['我暂停钢琴练习。', '更正：只是暂停上课，练习一直继续。'].map((content, i) => ({
    id: 'revision-' + i, title: 'test', createdAt: i + 1, updatedAt: i + 1, messages: [{ role: 'user', content, createdAt: i + 1 }],
  }))
  const refs = await Promise.all(sessions.map(session => sourceRef(session.id, 0, session.messages[0]!)))
  const current = { id: 'recognition', version: 2, createdAt: 1, status: 'active', content: '钢琴课暂停但练习一直继续。',
    subject: 'profile-user', basis: 'direct', kind: 'fact', eventTime: null, tags: ['钢琴'] } as NoteV2
  const previous = { ...current, version: 1, content: '用户暂停了钢琴练习。' }
  const notes = [{ note: current, grounds: { evidence: [refs[1]!] } }]
  const bridge: NoteV2RecallBridge = { snapshot: async () => ({ reason: 'ready', version: 'revision-snapshot', notes }), current: async () => true,
    neighbors: async () => ({ notes, relations: [], history: [{ forId: current.id, revision: { noteId: current.id, version: 1,
      operationId: 'original', action: 'ADD', changedAt: 1, reason: '来自原始暂停报告', snapshot: previous, grounds: { evidence: [refs[0]!] } } }] }) }
  const prepared = await prepareNoteV2Recall(bridge, sessions, 'query', '你以前为什么认为我还在练钢琴？', () => true, () => {})
  const result = JSON.parse(prepared!.select(null, () => true)[0]!)
  expect(result.previousRecognition).toMatchObject({ content: previous.content, version: 1, reason: '来自原始暂停报告' })
  expect(result.previousRecognition.sources[0].content).toBe(sessions[0]!.messages[0]!.content)
  sessions[0]!.messages[0] = { ...sessions[0]!.messages[0]!, content: '旧依据已被编辑。' }
  const stale = await prepareNoteV2Recall(bridge, sessions, 'query', '你以前为什么认为我还在练钢琴？', () => true, () => {})
  expect(JSON.parse(stale!.select(null, () => true)[0]!).previousRecognition).toBeUndefined()
})

it('ranks desktop observation Notes in one unified pool with conversation Notes without crowding out or leaking unrelated observations', async () => {
  const convTexts = [
    '我在看 Atlas 项目的文档目录。',
    'Atlas 项目下周要准备发布说明。',
    'Atlas 仓库的分支命名已经统一好了。',
  ]
  const sessions: ConversationSession[] = convTexts.map((content, i) => ({
    id: `conv-atlas-${i}`, title: `conv-${i}`, createdAt: 10 + i, updatedAt: 10 + i,
    messages: [{ role: 'user', content, createdAt: 10 + i }],
  }))
  const refs = await Promise.all(sessions.map(session => sourceRef(session.id, 0, session.messages[0]!)))
  const convNotes = convTexts.map((content, i) => ({
    note: { id: `conv-${i}`, version: 1, status: 'active', createdAt: 10 + i, content, subject: 'profile-user',
      kind: 'fact', basis: 'direct', eventTime: null, tags: ['Atlas'] } as NoteV2,
    grounds: { evidence: [refs[i]!] },
  }))
  const obsRef = { sessionId: 'desktop-observation-11111111-1111-4111-8111-111111111111', messageIndex: 2, digest: 'a'.repeat(64) }
  const obsNote = {
    note: { id: 'obs-atlas-err', version: 1, status: 'active', createdAt: 50,
      content: 'VS Code 显示 AtlasTileExporter 构建失败并出现 map-index missing 错误。',
      subject: 'desktop-display', kind: 'project-state', basis: 'inferred', eventTime: null,
      uncertainty: 'Supported by separate display readings. The actual outcome and actions taken are unknown.',
      tags: ['AtlasTileExporter', 'map-index'] } as NoteV2,
    grounds: { evidence: [obsRef] },
    observation: {
      app: 'VS Code', title: 'AtlasTileExporter.ts', kind: 'foreground-window' as const, endedBy: 'window-changed',
      reports: [],
      samples: [
        { firstReadAt: 1000, lastAt: 1000, lastReadAt: 1000, count: 1, display: 'Checking inputs', cited: [] },
        { firstReadAt: 2000, lastAt: 2000, lastReadAt: 2000, count: 2, display: 'AtlasTileExporter\nmap-index missing in region 04', cited: ['map-index missing in region 04'] },
      ],
      observedFrom: 1000, observedThrough: 2000, formedAt: 3000,
    },
  }
  const unrelatedObsRef = { sessionId: 'desktop-observation-22222222-2222-4222-8222-222222222222', messageIndex: 1, digest: 'b'.repeat(64) }
  const unrelatedObs = {
    note: { id: 'obs-weather', version: 1, status: 'active', createdAt: 60,
      content: '浏览器窗口显示上海今天晴朗微风。',
      subject: 'desktop-display', kind: 'event', basis: 'inferred', eventTime: null,
      uncertainty: 'Supported by one sampled display state. The state between or after the readings is unknown.',
      tags: ['天气'] } as NoteV2,
    grounds: { evidence: [unrelatedObsRef] },
    observation: {
      app: 'Chrome', title: '上海天气预报', kind: 'foreground-window' as const,
      reports: [],
      samples: [{ firstReadAt: 4000, lastReadAt: 4000, count: 1, display: '上海晴朗 18度', cited: ['上海晴朗 18度'] }],
      observedFrom: 4000, observedThrough: 4000, formedAt: 5000,
    },
  }
  const bridge: NoteV2RecallBridge = {
    snapshot: async () => ({ reason: 'ready', version: 'unified-v1', notes: [...convNotes, obsNote, unrelatedObs] }),
    current: async () => true,
  }
  const fits = (items: readonly string[]) => items.length <= 3 && items.join(',').length <= 2000

  // 1. Even with 3 Atlas conversation Notes competing, the highly relevant map-index observation Note ranks #1 and is NOT crowded out.
  const recall = await prepareNoteV2Recall(bridge, sessions, 'active-chat',
    'Atlas 里的 AtlasTileExporter 那个 map-index missing 报错是什么情况？', () => true, () => {}, () => true)
  expect(recall).toBeDefined()
  const selected = recall!.select(null, fits)
  expect(selected.length).toBeGreaterThanOrEqual(2)
  expect(recall!.usesDesktop?.(selected)).toBe(true)
  const parsed = selected.map(item => JSON.parse(item))
  expect(parsed[0]).toMatchObject({ historicalDesktopObservation: true, source: 'foreground-window-text' })
  expect(parsed[0].content).toContain('map-index missing')
  expect(parsed[0].cited[0].lines).toContain('map-index missing in region 04')
  expect(selected[0]!.length).toBeLessThan(650)
  expect(parsed.some(item => item.content.includes('上海'))).toBe(false)

  // 2. Unrelated or generic-window query must NOT inject unrelated desktop observations.
  const generic = await prepareNoteV2Recall(bridge, sessions, 'active-chat',
    '帮我推荐一杯适合下午喝的乌龙茶，顺便关一下窗口', () => true, () => {}, () => true)
  if (generic) {
    const genericSelected = generic.select(null, fits)
    expect(generic.usesDesktop?.(genericSelected)).toBe(false)
    expect(genericSelected.join('\n')).not.toContain('上海')
    expect(genericSelected.join('\n')).not.toContain('map-index')
  }
  const pureUnrelated = await prepareNoteV2Recall(bridge, sessions, 'active-chat',
    '推荐冰美式拿铁，顺便关掉窗口', () => true, () => {}, () => true)
  expect(pureUnrelated).toBeUndefined()
})

it('traverses cross-modal conversation-to-observation relations and surfaces evolution on resolved observation Notes', async () => {
  const convSession: ConversationSession = {
    id: 'conv-atlas-start', title: 'Atlas', createdAt: 1000, updatedAt: 1000,
    messages: [{ role: 'user', content: '我这周在做一个叫 Atlas 的项目，用 Vite 构建。', createdAt: 1000 }],
  }
  const convRef = await sourceRef(convSession.id, 0, convSession.messages[0]!)
  const obsErrRef = { sessionId: 'desktop-observation-33333333-3333-4333-8333-333333333333', messageIndex: 1, digest: 'c'.repeat(64) }
  const obsOkRef = { sessionId: 'desktop-observation-44444444-4444-4444-8444-444444444444', messageIndex: 1, digest: 'd'.repeat(64) }

  const convHead = {
    note: { id: 'conv-atlas', version: 1, status: 'active', createdAt: 1000,
      content: '用户这周在做 Atlas 项目，使用 Vite 构建。', subject: 'profile-user', kind: 'project-state', basis: 'direct', eventTime: null, tags: ['Atlas', 'Vite'] } as NoteV2,
    grounds: { evidence: [convRef] },
  }
  const obsErrHead = {
    note: { id: 'obs-err', version: 1, status: 'active', createdAt: 2000,
      content: 'VS Code 显示 Atlas Vite 构建失败：缺少 map-index。', subject: 'desktop-display', kind: 'project-state', basis: 'inferred', eventTime: null,
      uncertainty: 'Observed in 1 foreground display sample; actions and subsequent changes are unknown.', tags: ['Atlas', 'Vite'] } as NoteV2,
    grounds: { evidence: [obsErrRef] },
    observation: {
      app: 'Code.exe', title: 'Atlas — build', kind: 'foreground-window' as const, endedBy: 'interactive',
      reports: [],
      samples: [{ firstReadAt: 2000, lastReadAt: 2000, count: 1, display: 'Atlas Vite build failed: missing map-index', cited: ['Atlas Vite build failed: missing map-index'] }],
      observedFrom: 2000, observedThrough: 2000, formedAt: 2100,
    },
  }
  const obsOkHead = {
    note: { id: 'obs-ok', version: 1, status: 'active', createdAt: 3000,
      content: 'VS Code 显示 Atlas Vite 构建在 1.8s 内成功。', subject: 'desktop-display', kind: 'project-state', basis: 'inferred', eventTime: null,
      uncertainty: 'Observed in 1 foreground display sample; actions and subsequent changes are unknown.', tags: ['Atlas', 'Vite'] } as NoteV2,
    grounds: { evidence: [obsOkRef] },
    observation: {
      app: 'Code.exe', title: 'Atlas — build', kind: 'foreground-window' as const, endedBy: 'interactive',
      reports: [],
      samples: [{ firstReadAt: 3000, lastReadAt: 3000, count: 1, display: 'Atlas Vite build succeeded in 1.8s', cited: ['Atlas Vite build succeeded in 1.8s'] }],
      observedFrom: 3000, observedThrough: 3000, formedAt: 3100,
    },
  }
  const relations = [
    {
      key: 'rel-1', operationId: 'op-rel-1', action: 'LINK' as const, from: 'conv-atlas', to: 'obs-err', fromVersion: 1, toVersion: 1, type: 'CONTINUES' as const,
      scope: 'Atlas Vite 构建', method: 'semantic' as const, basis: 'inferred' as const, order: 'report' as const,
      reason: '打开项目后窗口记录了 Atlas 构建失败。', uncertainty: '仅反映报告与观测先后。', status: 'active' as const,
      createdAt: 2500, endedAt: null, sources: { evidence: [convRef, obsErrRef] },
    },
    {
      key: 'rel-2', operationId: 'op-rel-2', action: 'LINK' as const, from: 'obs-err', to: 'obs-ok', fromVersion: 1, toVersion: 1, type: 'STATE_CHANGE' as const,
      scope: 'Atlas Vite 构建结果', method: 'semantic' as const, basis: 'inferred' as const, order: 'report' as const,
      reason: '构建状态从失败变为 1.8s 内成功。', uncertainty: '仅反映观测先后，不确认当前状态。', status: 'active' as const,
      createdAt: 3500, endedAt: null, sources: { evidence: [obsErrRef, obsOkRef] },
    },
  ]
  const bridge: NoteV2RecallBridge = {
    snapshot: async () => ({ reason: 'ready', version: 'cross-v1', notes: [convHead, obsErrHead, obsOkHead] }),
    current: async () => true,
    neighbors: async () => ({ notes: [convHead, obsErrHead, obsOkHead], relations }),
  }
  const fits = (items: readonly string[]) => items.length <= 3 && items.join(',').length <= 2000

  // Asking about current state ("现在怎么样") should sort latest-known-report (obs-ok) first with evolution metadata!
  const recall = await prepareNoteV2Recall(bridge, [convSession], 'active-chat',
    'Atlas 那个 Vite 构建现在怎么样了？', () => true, () => {}, () => true)
  expect(recall).toBeDefined()
  const selected = recall!.select(null, fits)
  const parsed = selected.map(item => JSON.parse(item))
  const okEntry = parsed.find(item => item.content.includes('1.8s 内成功'))
  expect(okEntry).toBeDefined()
  expect(okEntry.evolution?.role).toBe('latest-known-report')
  expect(parsed[0].content).toContain('1.8s 内成功')
})

it('ranks corroborated English observation Notes above Chinese stop-unigram noise when vector search is unavailable and rejects unrelated queries', async () => {
  const convSessions: ConversationSession[] = [
    '你知道你和那些普通模型的区别在哪里吗？',
    '我最近又重新设计实施了一下，看看现在的表现如何。',
    '这是其中的一些，我再和你说一个我特别设计的区别。',
  ].map((content, i) => ({
    id: `conv-noise-${i}`, title: 'chat', createdAt: 100 + i, updatedAt: 100 + i,
    messages: [{ role: 'user', content, createdAt: 100 + i }],
  }))
  const convRefs = await Promise.all(convSessions.map(s => sourceRef(s.id, 0, s.messages[0]!)))
  const convHeads = convSessions.map((s, i) => ({
    note: {
      id: `conv-n-${i}`, version: 1, status: 'active', createdAt: 100 + i,
      content: `用户报告：${s.messages[0]!.content}`, subject: 'profile-user', kind: 'event', basis: 'direct', eventTime: null, tags: ['设计'],
    } as NoteV2,
    grounds: { evidence: [convRefs[i]!] },
  }))
  const obsRef = { sessionId: 'desktop-observation-11111111-1111-4111-8111-111111111111', messageIndex: 1, digest: 'd'.repeat(64) }
  const manySamples = Array.from({ length: 11 }, (_, idx) => ({
    firstReadAt: 1000 + idx * 1000, lastReadAt: 1000 + idx * 1000, count: 1,
    display: `Sample ${idx} lyrics line one\nline two\nline three\nline four`,
    cited: idx === 0 ? ['Solaris — Nova Band'] : [],
  }))
  const obsHead = {
    note: {
      id: 'obs-music', version: 1, status: 'active', createdAt: 2000,
      content: "In player, display showed NovaBand's 'Solaris' with lyrics.",
      subject: 'desktop-display', kind: 'event', basis: 'inferred', eventTime: null,
      uncertainty: 'Supported by separate display readings.', tags: ['NovaBand', 'player'],
    } as NoteV2,
    grounds: { evidence: [obsRef] },
    observation: {
      app: 'player', title: 'Solaris - NovaBand', kind: 'foreground-window' as const,
      reports: [], samples: manySamples, observedFrom: 1000, observedThrough: 12000, formedAt: 2000,
    },
  }
  const allNotes = [...convHeads, obsHead]
  const bridge: NoteV2RecallBridge = {
    snapshot: async () => ({ reason: 'ready', version: 'v-novec', notes: allNotes }),
    current: async () => true,
    // Simulate vectorStatus: 'unavailable' with case-insensitive metadata match
    candidates: async () => ({
      complete: true, vectorStatus: 'unavailable',
      candidates: [{ noteId: 'obs-music', noteVersion: 1, channels: ['metadata', 'bm25'], score: 0.04 }],
    }),
  }
  const fits = (items: readonly string[]) => items.length <= 3 && items.join(',').length <= 2000
  const recall = await prepareNoteV2Recall(bridge, convSessions, 'active-chat',
    '之前我和你一起听了novaband的什么歌曲？', () => true, () => {}, () => true)
  expect(recall).toBeDefined()
  const selected = recall!.select(null, fits).map(item => JSON.parse(item))
  expect(selected[0].content).toContain("NovaBand's 'Solaris'")
  expect(selected[0].historicalDesktopObservation).toBe(true)

  // Completely unrelated Chinese multi-char query must NOT trigger false single-char anchor recall.
  const unrelatedBridge: NoteV2RecallBridge = {
    snapshot: async () => ({ reason: 'ready', version: 'v-novec', notes: allNotes }),
    current: async () => true,
    candidates: async () => ({ complete: true, vectorStatus: 'unavailable', candidates: [] }),
  }
  const unrelated = await prepareNoteV2Recall(unrelatedBridge, convSessions, 'active-chat',
    '明天去火星吃什么午饭好？', () => true, () => {}, () => true)
  expect(unrelated).toBeUndefined()
})
