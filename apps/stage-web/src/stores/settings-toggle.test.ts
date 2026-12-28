import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from './settings'

afterEach(() => vi.unstubAllGlobals())

it('keeps retired sub-switches out of unified Note-only Memory profiles', async () => {
  const saved = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value) },
  }, aislingDesktop: { noteFormation: {}, noteRecall: {} } })
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  await settings.load()
  expect(settings.config.memory).toEqual({ enabled: false })
  expect('organizationEnabled' in settings.config.memory).toBe(false)
  expect('formationEnabled' in settings.config.memory).toBe(false)
  expect('noteRecallEnabled' in settings.config.memory).toBe(false)
  await settings.setMemoryEnabled(true)
  expect(settings.config.memory).toEqual({ enabled: true })
  await settings.setMemoryEnabled(false)
  expect(settings.config.memory).toEqual({ enabled: false })
})

it('persists module switches and removes disabled providers from new calls', async () => {
  const data = new Map<string, string>()
  vi.stubGlobal('window', { speechSynthesis: {}, localStorage: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  } })
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  await settings.load()

  expect(settings.activeTools).toHaveLength(1)
  await settings.setModuleEnabled('webSearch', false)
  expect(settings.activeTools).toHaveLength(0)
  await settings.setModuleEnabled('webSearch', true)
  expect(settings.activeTools).toHaveLength(1)

  await settings.setModuleEnabled('vision', true)
  expect(settings.config.vision.enabled).toBe(false)
  await settings.saveVision({ providerType: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: 'test', model: 'model' })
  await settings.setModuleEnabled('vision', true)
  expect(settings.activeVisionProvider).toBeDefined()
  await settings.setModuleEnabled('vision', false)
  expect(settings.activeVisionProvider).toBeUndefined()

  await settings.saveSpeech({ ...settings.config.speech, providerType: 'browser' })
  await settings.setModuleEnabled('speech', true)
  expect(settings.activeSpeechProvider).toBeDefined()
  await settings.setModuleEnabled('speech', false)
  expect(settings.activeSpeechProvider).toBeUndefined()
  expect(JSON.parse(data.get('aisling.config.v1')!).speech.enabled).toBe(false)
})

it('defaults Memory off and persists enable/disable across restarts without replacing the chat provider', async () => {
  const data = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) } } })
  setActivePinia(createPinia())
  const settings = useSettingsStore(); await settings.load()
  expect(settings.config.memory).toEqual({ enabled: false })
  const provider = { id: 'unchanged', complete: vi.fn(async () => ({ text: '' })) }
  settings.activeChatProvider = provider
  await settings.setMemoryEnabled(true)
  expect(settings.activeChatProvider).toBe(provider)
  setActivePinia(createPinia())
  const restarted = useSettingsStore(); await restarted.load()
  expect(restarted.config.memory).toEqual({ enabled: true })
  await restarted.setMemoryEnabled(false)
  setActivePinia(createPinia())
  const disabled = useSettingsStore(); await disabled.load()
  expect(disabled.config.memory).toEqual({ enabled: false })
  expect(JSON.parse(data.get('aisling.config.v1')!).memory).toEqual({ enabled: false })
  expect(provider.complete).not.toHaveBeenCalled()
})

it('clamps newly edited Desktop Awareness cooldown to 10-180s while preserving untouched legacy >180s values', async () => {
  const data = new Map<string, string>()
  data.set('aisling.config.v1', JSON.stringify({
    desktopAwareness: { enabled: false, cooldownSeconds: 240, jevApiKey: '' },
  }))
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  } })
  setActivePinia(createPinia())
  const settings = useSettingsStore(); await settings.load()
  expect(settings.config.desktopAwareness.cooldownSeconds).toBe(240)

  // Editing another field preserves the untouched legacy cooldown without silently changing frequency.
  await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, jevApiKey: 'sk-test' })
  expect(settings.config.desktopAwareness.cooldownSeconds).toBe(240)

  // Adjusting cooldown clamps to the new [10, 180] range.
  await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, cooldownSeconds: 260 })
  expect(settings.config.desktopAwareness.cooldownSeconds).toBe(180)
  await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, cooldownSeconds: 5 })
  expect(settings.config.desktopAwareness.cooldownSeconds).toBe(10)
})
