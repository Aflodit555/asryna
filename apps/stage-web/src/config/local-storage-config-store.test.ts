import { expect, it } from 'vitest'
import { createDefaultPlatformConfig } from '@aisling/core'
import { createLocalStorageConfigStore, DESKTOP_CONSENT_VERSION, desktopAwarenessWithPolicy } from './local-storage-config-store'

it('never treats legacy window-image flags as acceptance of the current agreement', async () => {
  for (const consent of [undefined, false, 'true', true]) {
    const defaults = createDefaultPlatformConfig()
    let raw = JSON.stringify({ ...defaults, desktopAwareness: { ...defaults.desktopAwareness, enabled: true, visualEnabled: consent } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
    const loaded = await store.get()
    await store.set(loaded)
    expect((await store.get()).desktopAwareness).toEqual(defaults.desktopAwareness)
  }
})

it('retires old quiet networking grants and keeps quiet networking off in the consented product policy', async () => {
  for (const quietCognitionEnabled of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), desktopAwareness: {
      enabled: true, cooldownSeconds: 30, jevApiKey: 'synthetic', situationEnabled: true, quietCognitionEnabled,
    } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
    const config = await store.get()
    expect(config.desktopAwareness.enabled).toBe(false)
    await store.set(config)
    expect((await store.get()).desktopAwareness.quietCognitionEnabled).toBeUndefined()
    expect(desktopAwarenessWithPolicy({ ...config.desktopAwareness,
      consent: { agreed: true, acceptedAt: Date.now(), version: DESKTOP_CONSENT_VERSION, recipient: '' } }, undefined)
      .quietCognitionEnabled).toBe(false)
  }
})

it('restores an explicitly dedicated embedding credential using the existing local configuration',async()=>{
  let raw=JSON.stringify({...createDefaultPlatformConfig(),memory:{enabled:true,embedding:{credentialSource:'dedicated',apiKey:'synthetic-only',endpoint:'https://dashscope.aliyuncs.com',model:'qwen3.7-text-embedding'}}})
  const store=createLocalStorageConfigStore({getItem:()=>raw,setItem:(_key,value)=>{raw=value}})
  const loaded=await store.get();await store.set(loaded);expect((await store.get()).memory.embedding?.apiKey).toBe('synthetic-only')
})

it('preserves backend embedding endpoint and model without retaining a duplicate credential', async () => {
  let raw=JSON.stringify({...createDefaultPlatformConfig(),memory:{enabled:true,embedding:{endpoint:'https://dashscope.aliyuncs.com',model:'qwen3.7-text-embedding',apiKey:'must-not-duplicate'}}})
  const store=createLocalStorageConfigStore({getItem:()=>raw,setItem:(_key,text)=>{raw=text}})
  const config=await store.get();await store.set(config)
  expect((await store.get()).memory.embedding).toEqual({endpoint:'https://dashscope.aliyuncs.com',model:'qwen3.7-text-embedding'})
  expect(raw).not.toContain('must-not-duplicate')
})

it('defaults missing Memory settings to off and preserves clean post-migration enabled state', async () => {
  for (const [memory, expected] of [
    [undefined, false],
    [{}, false],
    [{ enabled: 'true' }, false],
    [{ enabled: false }, false],
    [{ enabled: true }, true],
  ] as const) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), memory })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { raw = text } })
    const loaded = await store.get()
    expect(loaded.memory.enabled).toBe(expected)
    expect('formationEnabled' in loaded.memory).toBe(false)
    expect('noteRecallEnabled' in loaded.memory).toBe(false)
    await store.set(loaded)
    expect((await store.get()).memory.enabled).toBe(expected)
  }
})

it('migrates legacy Memory sub-switches without silently expanding permissions and strips obsolete keys', async () => {
  const cases = [
    { legacy: { enabled: true, formationEnabled: true, noteRecallEnabled: true }, expected: true },
    { legacy: { enabled: true, formationEnabled: false }, expected: false },
    { legacy: { enabled: true, formationEnabled: false, noteRecallEnabled: true }, expected: false },
    { legacy: { enabled: true, formationEnabled: true }, expected: false },
    { legacy: { enabled: true, formationEnabled: true, noteRecallEnabled: false }, expected: false },
    { legacy: { enabled: true, noteRecallEnabled: true }, expected: false },
    { legacy: { enabled: false, formationEnabled: true, noteRecallEnabled: true }, expected: false },
    { legacy: { enabled: true, formationEnabled: false, organizationEnabled: true, noteRecallEnabled: true }, expected: false },
  ]
  for (const item of cases) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), memory: item.legacy })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { raw = text } })
    const loaded = await store.get()
    expect(loaded.memory).toEqual({ enabled: item.expected })
    expect(JSON.parse(raw).memory).toEqual({ enabled: item.expected })
    // Reloading after one-shot migration is idempotent.
    expect((await store.get()).memory).toEqual({ enabled: item.expected })
  }
})

it('preserves legacy Desktop Awareness cooldown values above 180s on load while clamping invalid values', async () => {
  const defaults = createDefaultPlatformConfig()
  let raw = JSON.stringify({
    ...defaults,
    desktopAwareness: { enabled: false, cooldownSeconds: 240, jevApiKey: '' },
  })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  expect((await store.get()).desktopAwareness.cooldownSeconds).toBe(240)

  let overLimit = JSON.stringify({
    ...defaults,
    desktopAwareness: { enabled: false, cooldownSeconds: 600, jevApiKey: '' },
  })
  const clampedStore = createLocalStorageConfigStore({ getItem: () => overLimit, setItem: (_key, value) => { overLimit = value } })
  expect((await clampedStore.get()).desktopAwareness.cooldownSeconds).toBe(300)
})

it('ignores old short-term context flags and derives short-term context only after the current agreement', async () => {
  for (const value of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), desktopAwareness: {
      ...createDefaultPlatformConfig().desktopAwareness, situationEnabled: value } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { raw = text } })
    const result = await store.get()
    expect(desktopAwarenessWithPolicy(result.desktopAwareness, undefined).situationEnabled).toBeUndefined()
    await store.set(result)
    expect(JSON.parse(raw).desktopAwareness.situationEnabled).toBeUndefined()
  }
})

it('removes obsolete awareness settings from memory and persistence on load', async () => {
  const config = createDefaultPlatformConfig()
  let raw = JSON.stringify({ ...config, desktopAwareness: {
    enabled: true, cooldownSeconds: 15, maxBusyScore: 1.6, remarkable: 0.8, topicOpportunity: 0.65,
  } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  const loaded = await store.get()
  expect(loaded.desktopAwareness).toEqual({ enabled: false, cooldownSeconds: 15, jevApiKey: '' })
  expect(JSON.parse(raw)).toEqual(loaded)
  expect(loaded.consciousness).toEqual(config.consciousness)
})

it('discards saved Hearing credentials while preserving other settings', async () => {
  const defaults = createDefaultPlatformConfig()
  let raw = JSON.stringify({ ...defaults, hearing: { providerType: 'alibaba', apiKey: 'old-secret' } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  const expected = defaults
  expect(await store.get()).toEqual(expected)
  expect(JSON.parse(raw)).toEqual(expected)
  expect(raw).not.toContain('old-secret')
})

it('drops legacy same-target history switches on disk regardless of their value', async () => {
  for (const value of [undefined, false, 'true', true]) {
    let raw = JSON.stringify({ ...createDefaultPlatformConfig(), desktopAwareness: { enabled: false, cooldownSeconds: 30,
      jevApiKey: 'saved-key', policyReplyHistoryEnabled: value } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, next) => { raw = next } })
    const loaded = await store.get()
    expect(loaded.desktopAwareness.policyReplyHistoryEnabled).toBeUndefined()
    await store.set(loaded)
    expect(JSON.parse(raw).desktopAwareness.policyReplyHistoryEnabled).toBeUndefined()
  }
})

it('does not transfer Jev consent to the chat provider, and preserves formal settings', async () => {
  for (const value of [true, false, 'true']) {
    const original = createDefaultPlatformConfig()
    let raw = JSON.stringify({ ...original, desktopAwareness: { enabled: true, cooldownSeconds: 45, jevApiKey: 'saved', eventHistoryEnabled: value, replyHistoryEnabled: value } })
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, next) => { raw = next } })
    const result = await store.get()
    expect(result.desktopAwareness).toEqual({ enabled: false, cooldownSeconds: 45, jevApiKey: 'saved' })
    expect(raw).not.toContain('eventHistoryEnabled')
    expect(result.consciousness).toEqual(original.consciousness)
    expect(result.speech).toEqual(original.speech)
  }
})

it('keeps only a valid, current recipient-bound consent and migrates idempotently', async () => {
  const defaults = createDefaultPlatformConfig()
  const consciousness = { ...defaults.consciousness, baseUrl: 'https://example.com/v1', model: 'mock' }
  const recipient = JSON.stringify(['openai-compatible', consciousness.baseUrl, consciousness.model])
  const acceptedAt = Date.now()
  const consent = { agreed: true, acceptedAt, version: DESKTOP_CONSENT_VERSION, recipient } as const
  for (const [grant, valid] of [[consent, true], [{ ...consent, agreed: false }, false],
    [{ ...consent, version: DESKTOP_CONSENT_VERSION + 1 }, false], [{ ...consent, recipient: '' }, false],
    [{ ...consent, acceptedAt: acceptedAt + 60_000 }, false]] as const) {
    let raw = JSON.stringify({ ...defaults, consciousness, desktopAwareness: { enabled: true, consent: grant,
      cooldownSeconds: 75, jevApiKey: 'fixture-key', backgroundEnabled: true, quietCognitionEnabled: true } })
    let writes = 0
    const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, text) => { writes++; raw = text } })
    const { desktopAwareness } = await store.get()
    expect(desktopAwareness).toEqual({ enabled: valid, cooldownSeconds: 75, jevApiKey: 'fixture-key', ...(valid && { consent }) })
    expect((await store.get()).desktopAwareness).toEqual(desktopAwareness)
    expect(writes).toBe(1)
    if (valid) expect(desktopAwarenessWithPolicy(desktopAwareness, recipient)).toMatchObject({
      visualEnabled: true, backgroundEnabled: false, quietCognitionEnabled: false, situationEnabled: true,
      policyReplyHistoryEnabled: true, desktopChatRecipient: recipient,
    })
  }
})

it('migrates Tavily settings to keyless DuckDuckGo search', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), webSearch: { providerType: 'tavily', apiKey: 'old-key' } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  expect((await store.get()).webSearch).toEqual({ providerType: 'duckduckgo', enabled: true })
  expect(JSON.parse(raw).webSearch).toEqual({ providerType: 'duckduckgo', enabled: true })
})

it('keeps an explicitly disabled search disabled without retaining its old key', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), webSearch: { providerType: 'none', apiKey: 'old-key' } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  expect((await store.get()).webSearch).toEqual({ providerType: 'none', enabled: false })
  expect(JSON.parse(raw).webSearch).toEqual({ providerType: 'none', enabled: false })
})

it('migrates an old mock chat setting without losing its real provider fields', async () => {
  let raw = JSON.stringify({ ...createDefaultPlatformConfig(), consciousness: {
    providerType: 'mock', baseUrl: 'https://example.com/v1', apiKey: 'saved-key', model: 'saved-model', temperature: 0.7,
  } })
  const store = createLocalStorageConfigStore({ getItem: () => raw, setItem: (_key, value) => { raw = value } })
  const loaded = await store.get()
  expect(loaded.consciousness).toEqual({
    providerType: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: 'saved-key', model: 'saved-model', temperature: 0.7,
  })
  expect(JSON.parse(raw).consciousness).toEqual(loaded.consciousness)
})
