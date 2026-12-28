<script setup lang="ts">
import { t } from '../../i18n'
import { DEFAULT_OPENAI_BASE_URL, type ConsciousnessConfig } from '@aisling/core'
import { computed, reactive, ref, watch } from 'vue'

import { useSaveFlash } from '../../composables/use-save-flash'
import { useSettingsStore } from '../../stores/settings'
import { supportsChatImages } from '../../runtime/provider-factory'

const settings = useSettingsStore()
const { saved, flashSaved } = useSaveFlash()
const error = ref('')

const draft = reactive<ConsciousnessConfig>({ ...settings.config.consciousness })
const dirty = computed(() => JSON.stringify(draft) !== JSON.stringify(settings.config.consciousness))
const imageInput = computed({ get: () => supportsChatImages(draft), set: (enabled: boolean) => {
  draft.imageInput = { baseUrl: draft.baseUrl.trim(), model: draft.model.trim(), enabled }
} })
const temperaturePct = computed(() => `${Math.max(0, Math.min(100, (Number(draft.temperature) / 2) * 100))}%`)
const temperatureTicks = [0, 1, 2, 3, 4, 5, 6, 7, 8]

watch(() => settings.config.consciousness, (next) => {
  Object.assign(draft, next)
  draft.imageInput = next.imageInput
})

async function save(): Promise<void> {
  draft.temperature = Math.max(0, Math.min(2, Number(draft.temperature)))
  error.value = ''
  try { await settings.saveConsciousness({ ...draft }); flashSaved() }
  catch { error.value = 'Could not save settings.' }
}
</script>

<template>
  <form class="form" @submit.prevent="save">
    <label class="field">
      <span class="label">{{ t('Base URL') }}</span>
      <input v-model="draft.baseUrl" type="text" :placeholder="DEFAULT_OPENAI_BASE_URL" />
    </label>

    <label class="field">
      <span class="label">{{ t('API Key') }}</span>
      <input v-model="draft.apiKey" type="password" placeholder="sk-…" autocomplete="off" />
    </label>

    <label class="field">
      <span class="label">{{ t('Model') }}</span>
      <input v-model="draft.model" type="text" placeholder="gpt-4o-mini" />
    </label>

    <label class="field switch-field">
      <span class="label">{{ t('Accepts image input') }}</span>
      <input v-model="imageInput" type="checkbox" role="switch" class="pop-switch" />
    </label>

    <label class="field">
      <span class="label">{{ t('Temperature') }}</span>
      <div class="pop-range-wrap">
        <div class="pop-range-track">
          <input
            v-model.number="draft.temperature"
            type="range"
            class="pop-range"
            min="0"
            max="2"
            step="0.1"
            :style="{ '--range-pct': temperaturePct }"
          />
          <span class="pop-range-ticks" aria-hidden="true">
            <i v-for="tick in temperatureTicks" :key="tick" :class="{ major: tick % 2 === 0 }" />
          </span>
        </div>
        <output class="pop-range-value">{{ draft.temperature.toFixed(1) }}</output>
      </div>
    </label>

    <div class="actions">
      <p v-if="saved" class="status saved">{{ t('Saved.') }}</p>
      <p v-if="error" class="status error" role="status">{{ t(error) }}</p>
      <button type="submit" class="btn primary" :disabled="!dirty">{{ t('Save') }}</button>
    </div>
  </form>
</template>

<style scoped>
.switch-field {
  cursor: pointer;
}

.status {
  overflow-wrap: anywhere;
}
</style>
