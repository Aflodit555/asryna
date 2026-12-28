<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../../i18n'
import { useSettingsStore } from '../../stores/settings'
import ModuleToggle from './ModuleToggle.vue'
import Icon from '../Icon.vue'

const settings = useSettingsStore()
const bridge = window.aislingDesktop?.obsidianMirror
const config = computed(() => settings.config.memory.obsidianMirror ?? { enabled: false, vault: '' })
const vault = ref(config.value.vault)
const error = ref('')
const busy = ref(false)
let saving: Promise<void> = Promise.resolve()
watch(() => config.value.vault, value => { vault.value = value })
function save(enabled = config.value.enabled) {
  if (busy.value) return saving
  busy.value = true
  error.value = ''
  saving = (async () => {
    try { error.value = (await settings.saveObsidianMirror({ enabled, vault: vault.value }))?.error ?? '' }
    catch { error.value = 'Could not save settings.' }
    finally { busy.value = false }
  })()
  return saving
}
async function open() {
  await save()
  try { error.value = (await bridge?.open())?.error ?? 'Desktop database required.' }
  catch { error.value = 'Could not open Obsidian. Check the vault and installation.' }
}
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  const refresh = async () => {
    if (document.hidden || busy.value || !bridge || !config.value.enabled) return
    try { error.value = (await bridge.status()).error }
    catch { error.value = 'Memory database unavailable.' }
  }
  void refresh()
  timer = setInterval(refresh, 5000)
})
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div class="obsidian-row module-toggle" :class="{ invalid: error }" :title="t(error)">
    <label for="obsidian-vault">{{ t('Obsidian mirror') }}</label>
    <input id="obsidian-vault" v-model="vault" type="text" :title="error ? t(error) : vault" :aria-label="t('Obsidian vault path')"
      :aria-invalid="!!error" :disabled="busy" spellcheck="false" @change="save()" @keydown.enter.prevent="save()">
    <button type="button" class="icon-btn obsidian-open" :aria-label="t('Open in Obsidian')" :title="t('Open in Obsidian')" :disabled="!bridge || !vault.trim()" @click="open">
      <Icon name="external" :size="17" />
    </button>
    <ModuleToggle :label="'Sync Obsidian'" :enabled="config.enabled" :disabled="busy || !bridge || (!config.enabled && !vault.trim())" @change="save($event)" />
    <span class="mirror-announcement" role="status">{{ t(error) }}</span>
  </div>
</template>

<style scoped>
.obsidian-row { display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
.obsidian-row > label { flex: none; white-space: nowrap; font-size: .9rem; font-weight: 600; color: var(--color-ink); }
.obsidian-row > input { flex: 1; min-width: 0; width: 0; height: 30px; padding: 0 10px; font: inherit; font-size: .88rem; color: var(--color-ink); background: var(--color-field); border: 1px solid var(--color-border-soft); border-radius: var(--radius-xs); text-overflow: ellipsis; }
.obsidian-row > input:hover { border-color: var(--color-border); }
.obsidian-row > input:focus { outline: none; border-color: var(--color-border); background: var(--color-field-focus); box-shadow: inset 0 -2px 0 var(--color-focus, var(--color-accent)); text-overflow: clip; }
.obsidian-row.invalid > input { border-color: var(--color-danger); }
.obsidian-row :deep(.module-toggle) { flex: none; padding: 0; margin: 0; border: 0; background: transparent; box-shadow: none; min-height: auto; height: auto; }
.obsidian-row :deep(.toggle-line) { display: flex; min-height: auto; }
.obsidian-row :deep(.toggle-line > span), .mirror-announcement { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.obsidian-open { width: 28px; height: 28px; border: var(--border-hairline); box-shadow: none; }
@media (max-width: 480px) { .obsidian-row { gap: 9px; padding-inline: 10px; } }
</style>
