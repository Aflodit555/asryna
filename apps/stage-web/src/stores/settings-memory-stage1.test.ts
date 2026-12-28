import { createRequire } from 'node:module'

import { createDefaultPlatformConfig, DESKTOP_COOLDOWN_MAX } from '@aisling/core'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, h, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { createLocalStorageConfigStore, normalizeMemoryConfig } from '../config/local-storage-config-store'
import DesktopAwarenessSettingsPage from '../pages/settings/desktop-awareness.vue'
import MemorySettingsPage from '../pages/settings/memory.vue'
import { useSettingsStore } from './settings'
import { useStageStore } from './stage'

const cjsRequire = createRequire(import.meta.url)

interface TestVNode {
  kind: 'element' | 'text' | 'comment'
  tag?: string
  text: string
  value: string
  checked: boolean
  props: Record<string, unknown>
  listeners: Record<string, ((...args: unknown[]) => void)[]>
  parent: TestVNode | null
  children: TestVNode[]
  addEventListener: (event: string, fn: (...args: unknown[]) => void) => void
  removeEventListener: (event: string, fn: (...args: unknown[]) => void) => void
}

function createNodeTestRenderer() {
  function makeNode(kind: TestVNode['kind'], tag?: string, text = ''): TestVNode {
    const node: TestVNode = {
      kind,
      tag,
      text,
      value: '',
      checked: false,
      props: {},
      listeners: {},
      parent: null,
      children: [],
      addEventListener(event, fn) {
        ;(node.listeners[event] ??= []).push(fn)
      },
      removeEventListener(event, fn) {
        const list = node.listeners[event]
        if (!list)
          return
        const idx = list.indexOf(fn)
        if (idx >= 0)
          list.splice(idx, 1)
      },
    }
    return node
  }
  const renderer = createRenderer<TestVNode, TestVNode>({
    patchProp(el, key, _prevValue, nextValue) {
      if (key.startsWith('on') && key.length > 2 && key[2] === key[2].toUpperCase()) {
        const eventName = key.slice(2).toLowerCase()
        el.listeners[eventName] = Array.isArray(nextValue)
          ? nextValue.filter((fn): fn is (...args: unknown[]) => void => typeof fn === 'function')
          : typeof nextValue === 'function' ? [nextValue as (...args: unknown[]) => void] : []
      }
      else {
        el.props[key] = nextValue
      }
    },
    insert(el, parent, anchor) {
      if (el.parent) {
        const oldIdx = el.parent.children.indexOf(el)
        if (oldIdx >= 0)
          el.parent.children.splice(oldIdx, 1)
      }
      el.parent = parent
      if (anchor) {
        const idx = parent.children.indexOf(anchor)
        if (idx >= 0) {
          parent.children.splice(idx, 0, el)
          return
        }
      }
      parent.children.push(el)
    },
    remove(el) {
      if (!el.parent)
        return
      const idx = el.parent.children.indexOf(el)
      if (idx >= 0)
        el.parent.children.splice(idx, 1)
      el.parent = null
    },
    createElement: type => makeNode('element', type),
    createText: text => makeNode('text', undefined, text),
    createComment: text => makeNode('comment', undefined, text),
    setText(node, text) { node.text = text },
    setElementText(el, text) {
      el.children = text ? [makeNode('text', undefined, text)] : []
    },
    parentNode: node => node.parent,
    nextSibling(node) {
      if (!node.parent)
        return null
      const idx = node.parent.children.indexOf(node)
      return idx >= 0 && idx + 1 < node.parent.children.length ? node.parent.children[idx + 1] : null
    },
  })
  return { renderer, makeRoot: () => makeNode('element', 'root') }
}

function nodeText(node: TestVNode): string {
  if (node.kind === 'text')
    return node.text
  if (node.kind === 'comment')
    return ''
  return node.children.map(nodeText).join('')
}

function findAll(root: TestVNode, predicate: (node: TestVNode) => boolean): TestVNode[] {
  const out: TestVNode[] = []
  function walk(cur: TestVNode) {
    if (predicate(cur))
      out.push(cur)
    for (const child of cur.children)
      walk(child)
  }
  walk(root)
  return out
}

function hasClass(node: TestVNode, className: string): boolean {
  const raw = node.props.class
  return typeof raw === 'string' && raw.split(/\s+/).includes(className)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Unified Memory and Desktop Awareness settings consolidation', () => {
  it('aligns desktop initial profile config with @aisling/core createDefaultPlatformConfig', () => {
    const desktopProfile = cjsRequire('../../../stage-desktop/desktop-profile.cjs') as {
      defaultInitialDesktopConfig: () => unknown
    }
    expect(desktopProfile.defaultInitialDesktopConfig()).toEqual(createDefaultPlatformConfig())
  })

  it('migrates legacy Memory sub-switches safely without expanding permissions and preserves companion settings', async () => {
    const defaults = createDefaultPlatformConfig()
    const recipient = JSON.stringify(['openai-compatible', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3.8-flash'])
    const observation = { version: 2 as const, id: '11111111-1111-4111-8111-111111111111', recipient }

    const cases = [
      {
        saved: { enabled: true, formationEnabled: false, noteRecallEnabled: true },
        expected: { enabled: false },
      },
      {
        saved: {
          enabled: true,
          formationEnabled: true,
          noteRecallEnabled: true,
          observation,
          obsidianMirror: { enabled: true, vault: 'D:\\Vault' },
          embedding: { credentialSource: 'reuse' as const, model: 'qwen3.7-text-embedding' },
        },
        expected: {
          enabled: true,
          observation,
          obsidianMirror: { enabled: true, vault: 'D:\\Vault' },
          embedding: { credentialSource: 'reuse' as const, model: 'qwen3.7-text-embedding' },
        },
      },
      {
        saved: { enabled: false, formationEnabled: false },
        expected: { enabled: false },
      },
      {
        saved: { enabled: true },
        expected: { enabled: true },
      },
    ]

    for (const item of cases) {
      expect(normalizeMemoryConfig(item.saved, defaults.memory, recipient)).toEqual(item.expected)
      let raw = JSON.stringify({
        ...defaults,
        consciousness: { ...defaults.consciousness, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-flash', apiKey: 'synthetic' },
        memory: item.saved,
      })
      const store = createLocalStorageConfigStore({
        getItem: () => raw,
        setItem: (_k, v) => { raw = v },
      })
      expect((await store.get()).memory).toEqual(item.expected)
    }
  })

  it('renders Memory page flat without Formation/Recall/Advanced and guides unavailable DashScope reuse', async () => {
    const storageMap = new Map<string, string>()
    let setCalls = 0
    const initial = {
      ...createDefaultPlatformConfig(),
      consciousness: {
        providerType: 'openai-compatible' as const,
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'synthetic-key',
        model: 'synthetic-model',
        temperature: 1,
      },
      memory: { enabled: false },
    }
    storageMap.set('aisling.config.v1', JSON.stringify(initial))

    const observationStatusFn = vi.fn(async () => ({ state: 'prerequisites', canAuthorize: false, canRevoke: false }))
    const noteFormationNextFn = vi.fn(async () => null)

    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          setCalls++
          storageMap.set(key, value)
        },
      },
      aislingDesktop: {
        storage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, value: string) => {
            setCalls++
            storageMap.set(key, value)
            return true
          },
        },
        noteFormation: {
          delivered: vi.fn(),
          flush: vi.fn(),
          next: noteFormationNextFn,
          prepare: vi.fn(),
          submit: vi.fn(),
          fail: vi.fn(),
          recordInteractiveObservation: vi.fn(),
        },
        noteRecall: {
          snapshot: vi.fn(async () => ({ reason: 'ready', version: 'v1', notes: [] })),
          current: vi.fn(async () => true),
          neighbors: vi.fn(async () => []),
          candidates: vi.fn(async () => []),
        },
        noteReview: {
          list: vi.fn(async () => ({ pending: 0, items: [] })),
          decide: vi.fn(),
          retry: vi.fn(),
        },
        observationMemory: {
          status: observationStatusFn,
          set: vi.fn(),
        },
        obsidianMirror: {
          configure: vi.fn(async () => ({ running: false, error: '' })),
          status: vi.fn(async () => ({ running: false, error: '' })),
          open: vi.fn(async () => ({ error: '' })),
        },
      },
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const settings = useSettingsStore()
    await settings.load()
    const stage = useStageStore()
    await nextTick()
    const writesDuringInit = setCalls

    expect(settings.config.memory).toEqual({ enabled: false })
    expect(stage.memoryRecallEnabled).toBe(false)
    expect(noteFormationNextFn).not.toHaveBeenCalled()

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/memory', name: 'settings-memory', component: MemorySettingsPage }],
    })
    await router.push('/settings/memory')
    await router.isReady()

    const { renderer, makeRoot } = createNodeTestRenderer()
    const root = makeRoot()
    const app = renderer.createApp({ render: () => h(MemorySettingsPage) })
    app.use(pinia)
    app.use(router)
    app.mount(root)
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 30))

    try {
      expect(observationStatusFn).toHaveBeenCalled()
      expect(setCalls).toBe(writesDuringInit)

      // No Advanced collapsible section and no Formation / Recall sub-switches.
      expect(findAll(root, n => n.tag === 'details' && hasClass(n, 'advanced-settings'))).toHaveLength(0)
      const allText = nodeText(root)
      expect(allText).toContain('Enable memory')
      expect(allText).toContain('Provider')
      expect(allText).toContain('API Endpoint')
      expect(allText).toContain('Credential source')
      expect(allText).toContain('Model')
      expect(allText).toContain('Observation memory')
      expect(allText).toContain('Obsidian mirror')
      expect(allText).toContain('No reusable DashScope API key found')

      const toggles = findAll(root, n => hasClass(n, 'module-toggle'))
      const findToggleInput = (labelText: string) => {
        const row = toggles.find(n => findAll(n, s => s.tag === 'span').some(s => nodeText(s).trim() === labelText))
        return row ? findAll(row, n => n.tag === 'input')[0] : undefined
      }
      expect(findToggleInput('Formation')).toBeUndefined()
      expect(findToggleInput('Recall')).toBeUndefined()

      // Enabling Memory updates unified enabled state and persists.
      const memoryInput = findToggleInput('Enable memory')
      expect(memoryInput?.props.checked).toBe(false)
      for (const fn of memoryInput!.listeners.change ?? [])
        fn({ target: { checked: true } })
      await nextTick()
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(settings.config.memory.enabled).toBe(true)
      expect(stage.memoryRecallEnabled).toBe(true)

      // Configuring a DashScope consciousness route makes reuse available and clears the hint.
      await settings.saveConsciousness({
        ...settings.config.consciousness,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-dashscope',
        model: 'qwen3.8-flash',
      })
      await nextTick()
      expect(nodeText(root)).not.toContain('No reusable DashScope API key found')
    }
    finally {
      app.unmount()
    }
  })

  it('renders Desktop Awareness with cooldown outside Advanced (max 180s) and preserves legacy >180s notice', async () => {
    const storageMap = new Map<string, string>()
    storageMap.set('aisling.config.v1', JSON.stringify({
      ...createDefaultPlatformConfig(),
      desktopAwareness: { enabled: false, cooldownSeconds: 240, jevApiKey: '' },
    }))
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => { storageMap.set(key, value) },
      },
      aislingDesktop: {
        storage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, value: string) => { storageMap.set(key, value); return true },
        },
        workspaceFiles: {
          status: vi.fn(async () => ({ enabled: false })),
          setRoot: vi.fn(async () => ({ enabled: false })),
          chooseRoot: vi.fn(async () => ({ enabled: false })),
        },
      },
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const settings = useSettingsStore()
    await settings.load()

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/desktop-awareness', name: 'settings-desktop-awareness', component: DesktopAwarenessSettingsPage }],
    })
    await router.push('/settings/desktop-awareness')
    await router.isReady()

    const { renderer, makeRoot } = createNodeTestRenderer()
    const root = makeRoot()
    const app = renderer.createApp({ render: () => h(DesktopAwarenessSettingsPage) })
    app.use(pinia)
    app.use(router)
    app.mount(root)
    await nextTick()

    try {
      const advanced = findAll(root, n => n.tag === 'details' && hasClass(n, 'advanced-settings'))
      expect(advanced).toHaveLength(1)
      expect(advanced[0]!.props.open).toBeUndefined()
      expect(findAll(advanced[0]!, n => n.tag === 'input')).toHaveLength(0)
      expect(nodeText(advanced[0]!)).toContain('Advanced')
      expect(nodeText(advanced[0]!)).toContain('Workspace folder (read-only)')

      const sliders = findAll(root, n => n.tag === 'input' && n.props.type === 'range')
      expect(sliders).toHaveLength(1)
      expect(Number(sliders[0]!.props.min)).toBe(10)
      expect(Number(sliders[0]!.props.max)).toBe(DESKTOP_COOLDOWN_MAX)
      expect(Number(sliders[0]!.props.step)).toBe(5)
      expect(nodeText(root)).toContain('240s')
      expect(nodeText(root)).toContain('Saved legacy cooldown exceeds the 180s limit')
    }
    finally {
      app.unmount()
    }
  })
})
