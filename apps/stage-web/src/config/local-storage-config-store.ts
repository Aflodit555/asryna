import {
  createDefaultPlatformConfig,
  inferAlibabaTtsTransport,
  type ConfigStore,
  type DesktopAwarenessConfig,
  type PlatformConfig,
} from '@aisling/core'

import policy from '../../../stage-desktop/desktop-awareness-policy.json'
import { observationGrant } from '../../../stage-desktop/observation-contract.mjs'
import {
  hasLegacyMemoryFields,
  migrateMemoryEnabled,
  normalizeDesktopCooldown,
} from '../../../stage-desktop/memory-config-migration.mjs'
import { desktopChatRecipient } from '../runtime/provider-factory'
import type { PersistentStorage } from '../storage/desktop-storage'

const KEY = 'aisling.config.v1'
const LEGACY_CONSCIOUSNESS_KEY = 'aisling.consciousness.config.v1'
export const DESKTOP_CONSENT_VERSION = policy.version

export function hasDesktopConsent(awareness: DesktopAwarenessConfig, recipient: string | undefined): boolean {
  const consent = awareness.consent
  return consent?.agreed === true && consent.version === DESKTOP_CONSENT_VERSION
    && Number.isSafeInteger(consent.acceptedAt) && consent.acceptedAt > 0 && consent.acceptedAt <= Date.now()
    && consent.recipient === (recipient ?? '')
}

export function desktopAwarenessConfig(
  awareness: DesktopAwarenessConfig,
  recipient: string | undefined,
  options: { allowLegacyCooldown?: boolean } = {},
): DesktopAwarenessConfig {
  const consent = hasDesktopConsent(awareness, recipient) ? awareness.consent : undefined
  return {
    enabled: !!consent && awareness.enabled === true,
    cooldownSeconds: normalizeDesktopCooldown(awareness.cooldownSeconds, { allowLegacy: options.allowLegacyCooldown }),
    jevApiKey: typeof awareness.jevApiKey === 'string' ? awareness.jevApiKey : '',
    ...(consent && { consent: { agreed: true, version: consent.version, acceptedAt: consent.acceptedAt, recipient: consent.recipient } }),
  }
}

export function desktopAwarenessWithPolicy(
  awareness: DesktopAwarenessConfig,
  recipient: string | undefined,
  options: { allowLegacyCooldown?: boolean } = {},
): DesktopAwarenessConfig {
  const config = desktopAwarenessConfig(awareness, recipient, options)
  return config.consent ? { ...config, ...policy.defaults, desktopChatEnabled: !!recipient, desktopChatRecipient: recipient } : config
}

type RawMemoryConfig = Partial<PlatformConfig['memory']> & {
  formationEnabled?: unknown
  noteRecallEnabled?: unknown
  organizationEnabled?: unknown
}

/**
 * Authoritative normalization and legacy migration boundary for Memory config.
 * Legacy sub-switches (`formationEnabled`, `noteRecallEnabled`, `organizationEnabled`)
 * are converted once into the unified `enabled` flag without silently expanding
 * prior permissions, and stripped before formal runtime use.
 */
export function normalizeMemoryConfig(
  rawMemory: RawMemoryConfig | undefined,
  defaults: PlatformConfig['memory'],
  recipient: string | undefined,
): PlatformConfig['memory'] {
  const memoryEnabled = migrateMemoryEnabled(rawMemory, defaults.enabled)
  const observation = observationGrant(rawMemory?.observation, recipient)
  return {
    enabled: memoryEnabled,
    ...(observation && { observation }),
    ...(rawMemory?.obsidianMirror && {
      obsidianMirror: {
        enabled: rawMemory.obsidianMirror.enabled === true,
        vault: typeof rawMemory.obsidianMirror.vault === 'string' ? rawMemory.obsidianMirror.vault : '',
      },
    }),
    ...(rawMemory?.embedding && {
      embedding: {
        ...(rawMemory.embedding.credentialSource === 'dedicated'
          ? { credentialSource: 'dedicated' as const, apiKey: typeof rawMemory.embedding.apiKey === 'string' ? rawMemory.embedding.apiKey : '' }
          : rawMemory.embedding.credentialSource === 'reuse' ? { credentialSource: 'reuse' as const } : {}),
        ...(typeof rawMemory.embedding.endpoint === 'string' && { endpoint: rawMemory.embedding.endpoint }),
        ...(typeof rawMemory.embedding.model === 'string' && { model: rawMemory.embedding.model }),
      },
    }),
  }
}

/**
 * localStorage-backed `ConfigStore` for the unified platform config. All module
 * settings share one store; the API keys live
 * only in the browser and never in source control. Swap the storage
 * implementation behind the same `ConfigStore` interface to move to a file or
 * service later.
 */
export function createLocalStorageConfigStore(storage: PersistentStorage = window.localStorage): ConfigStore {
  return {
    async get() {
      const defaults = createDefaultPlatformConfig()
      try {
        const raw = storage.getItem(KEY)
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PlatformConfig> & { memory?: RawMemoryConfig }
          const consciousness = { ...defaults.consciousness, ...parsed.consciousness, providerType: 'openai-compatible' as const }
          const desktopAwareness = desktopAwarenessConfig(
            { ...defaults.desktopAwareness, ...parsed.desktopAwareness },
            desktopChatRecipient(consciousness),
            { allowLegacyCooldown: true },
          )
          const storedSpeech = parsed.speech as Partial<PlatformConfig['speech']> | undefined
          // Derive transport from the saved endpoint protocol when available,
          // preserving legacy HTTP configs without a transport field.
          const speechEndpoint = typeof storedSpeech?.endpoint === 'string' ? storedSpeech.endpoint : defaults.speech.endpoint
          const migratedTransport = inferAlibabaTtsTransport(
            speechEndpoint,
            storedSpeech?.transport ?? defaults.speech.transport,
          )
          const webSearch: PlatformConfig['webSearch'] = {
            providerType: parsed.webSearch?.providerType === 'none' ? 'none' : 'duckduckgo',
            enabled: parsed.webSearch?.enabled ?? parsed.webSearch?.providerType !== 'none',
          }
          const recipient = desktopChatRecipient(consciousness)
          const memory = normalizeMemoryConfig(parsed.memory, defaults.memory, recipient)
          const config = {
            consciousness,
            desktopAwareness,
            speech: { ...defaults.speech, ...parsed.speech, enabled: storedSpeech?.enabled ?? (storedSpeech?.providerType !== undefined && storedSpeech.providerType !== 'none'), transport: migratedTransport },
            vision: { ...defaults.vision, ...parsed.vision, enabled: parsed.vision?.enabled ?? (parsed.vision?.providerType !== undefined && parsed.vision?.providerType !== 'none') },
            webSearch,
            memory,
          }
          if (Object.hasOwn(parsed, 'hearing')
            || hasLegacyMemoryFields(parsed.memory)
            || parsed.speech?.enabled === undefined || parsed.vision?.enabled === undefined || parsed.webSearch?.enabled === undefined
            || parsed.consciousness?.providerType !== 'openai-compatible'
            || JSON.stringify(parsed.desktopAwareness) !== JSON.stringify(desktopAwareness)
            || (parsed.webSearch && (parsed.webSearch.providerType !== webSearch.providerType || Object.keys(parsed.webSearch).some(key => key !== 'providerType' && key !== 'enabled'))))
            storage.setItem(KEY, JSON.stringify(config))
          return config
        }

        // v0.1.1 stored only the consciousness config under a different key.
        const legacy = storage.getItem(LEGACY_CONSCIOUSNESS_KEY)
        if (legacy) {
          const old = JSON.parse(legacy) as Record<string, unknown>
          return { ...defaults, consciousness: { ...defaults.consciousness, ...old, providerType: 'openai-compatible' } }
        }

        return defaults
      }
      catch {
        return defaults
      }
    },
    async set(config) {
      const recipient = desktopChatRecipient(config.consciousness)
      const stored = {
        ...config,
        desktopAwareness: desktopAwarenessConfig(config.desktopAwareness, recipient, { allowLegacyCooldown: true }),
        memory: normalizeMemoryConfig(config.memory, createDefaultPlatformConfig().memory, recipient),
      }
      if ((storage.setItem(KEY, JSON.stringify(stored)) as unknown) === false)
        throw new Error('Configuration storage write failed')
    },
  }
}
