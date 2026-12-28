<script setup lang="ts">
import { t } from '../../i18n'
import {
  DEFAULT_ALIBABA_TTS_MODEL,
  DEFAULT_ALIBABA_TTS_VOICE,
  DEFAULT_ALIBABA_TTS_WEBSOCKET_URL,
  inferAlibabaTtsTransport,
  type SpeechConfig,
} from '@aisling/core'
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'

import { useSaveFlash } from '../../composables/use-save-flash'
import SettingsSelect from './SettingsSelect.vue'
import { listBrowserVoices, pickPreferredVoice } from '../../providers/browser-speech-provider'
import { useSettingsStore } from '../../stores/settings'

const settings = useSettingsStore()
const { saved, flashSaved } = useSaveFlash()

const editable = (config: SpeechConfig): Omit<SpeechConfig, 'enabled'> => ({
  providerType: config.providerType,
  apiKey: config.apiKey,
  model: config.model,
  voice: config.voice,
  transport: config.transport,
  endpoint: config.endpoint,
})

const draft = reactive(editable(settings.config.speech))
watch(() => editable(settings.config.speech), (next) => {
  Object.assign(draft, next)
})

const isBrowser = computed(() => draft.providerType === 'browser')
const isAlibaba = computed(() => draft.providerType === 'alibaba')

const dirty = computed(() => {
  const current = settings.config.speech
  if (draft.providerType !== current.providerType) return true
  if (draft.providerType === 'browser')
    return draft.voice !== current.voice
  if (draft.providerType === 'alibaba') {
    return draft.endpoint.trim() !== current.endpoint.trim()
      || draft.apiKey.trim() !== current.apiKey.trim()
      || draft.model.trim() !== current.model.trim()
      || draft.voice.trim() !== current.voice.trim()
  }
  return false
})

const canSave = computed(() => (
  !settings.moduleBusy.speech
  && draft.providerType !== 'none'
  && (dirty.value || settings.activationRequested.speech)
))

const voices = ref<SpeechSynthesisVoice[]>(listBrowserVoices())

function refreshVoices(): void {
  voices.value = listBrowserVoices()
  if (isBrowser.value && voices.value.length && !voices.value.some(voice => voice.name === draft.voice))
    draft.voice = pickPreferredVoice(voices.value)?.name ?? ''
}

watch(() => draft.providerType, (provider) => {
  if (provider === 'browser') {
    refreshVoices()
  }
  else if (provider === 'alibaba') {
    if (!draft.endpoint.trim())
      draft.endpoint = DEFAULT_ALIBABA_TTS_WEBSOCKET_URL
    if (!draft.model.trim())
      draft.model = DEFAULT_ALIBABA_TTS_MODEL
    if (!draft.voice.trim() || voices.value.some(voice => voice.name === draft.voice))
      draft.voice = DEFAULT_ALIBABA_TTS_VOICE
  }
})

watch(
  () => [draft.providerType, draft.endpoint, draft.apiKey, draft.model, draft.voice],
  () => {
    if (settings.moduleError.speech)
      settings.moduleError.speech = ''
  },
)

onMounted(() => {
  refreshVoices()
  window.speechSynthesis?.addEventListener('voiceschanged', refreshVoices)
})
onUnmounted(() => {
  window.speechSynthesis?.removeEventListener('voiceschanged', refreshVoices)
  settings.moduleError.speech = ''
})

async function save(): Promise<void> {
  if (!canSave.value) return
  const endpoint = draft.endpoint.trim()
  const payload: Omit<SpeechConfig, 'enabled'> = {
    ...draft,
    endpoint,
    apiKey: draft.apiKey.trim(),
    model: draft.model.trim(),
    voice: draft.voice.trim(),
    transport: draft.providerType === 'alibaba'
      ? inferAlibabaTtsTransport(endpoint, draft.transport)
      : draft.transport,
  }
  const enable = settings.saveAndEnable.speech || settings.config.speech.enabled
  if (await settings.saveSpeech(payload, enable))
    flashSaved()
}
</script>

<template>
  <form class="form" @submit.prevent="save">
    <div class="field">
      <span class="label">{{ t('Provider') }}</span>
      <SettingsSelect
        :model-value="draft.providerType"
        :options="[
          { value: 'browser', label: t('Browser / System Voice') },
          { value: 'alibaba', label: 'Alibaba (DashScope TTS)' },
        ]"
        :label="t('Provider')"
        :placeholder="t('Select provider')"
        @update:model-value="draft.providerType = $event as SpeechConfig['providerType']"
      />
    </div>

    <template v-if="isAlibaba">
      <label class="field">
        <span class="label">{{ t('Endpoint') }}</span>
        <input v-model="draft.endpoint" type="text" :placeholder="DEFAULT_ALIBABA_TTS_WEBSOCKET_URL" />
      </label>

      <label class="field">
        <span class="label">{{ t('API Key') }}</span>
        <input v-model="draft.apiKey" type="password" placeholder="sk-…" autocomplete="off" />
      </label>

      <label class="field">
        <span class="label">{{ t('Model') }}</span>
        <input v-model="draft.model" type="text" :placeholder="DEFAULT_ALIBABA_TTS_MODEL" />
      </label>

      <label class="field">
        <span class="label">{{ t('Voice') }}</span>
        <input v-model="draft.voice" type="text" :placeholder="DEFAULT_ALIBABA_TTS_VOICE" />
      </label>
    </template>

    <template v-else-if="isBrowser">
      <div class="field">
        <span class="label">{{ t('Voice') }}</span>
        <SettingsSelect
          v-model="draft.voice"
          :options="voices.map(voice => ({ value: voice.name, label: `${voice.name} (${voice.lang})` }))"
          :label="t('Voice')"
          :placeholder="t('System default')"
        />
      </div>
    </template>

    <div class="actions">
      <p v-if="saved" class="status saved">{{ t('Saved.') }}</p>
      <p v-else-if="settings.moduleError.speech" class="status error" role="status">{{ t(settings.moduleError.speech) }}</p>
      <button type="submit" class="btn primary" :disabled="!canSave">{{ t('Save') }}</button>
    </div>
  </form>
</template>

<style scoped>
.status {
  overflow-wrap: anywhere;
}
</style>
