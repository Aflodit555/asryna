<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '../../i18n'
import { useSaveFlash } from '../../composables/use-save-flash'
import { useSettingsStore } from '../../stores/settings'
import { useStageStore } from '../../stores/stage'

const settings = useSettingsStore()
const stage = useStageStore()
const workspaceError = ref('')
const hasWorkspaceBridge = computed(() => typeof window !== 'undefined' && !!window.aislingDesktop?.workspaceFiles?.chooseRoot)

async function chooseWorkspace() {
  workspaceError.value = ''
  try { await stage.chooseWorkspaceRoot() } catch { workspaceError.value = 'Could not save settings.' }
}

async function revokeWorkspace() {
  workspaceError.value = ''
  try { await stage.setWorkspaceRoot(null) } catch { workspaceError.value = 'Could not save settings.' }
}
const { saved, flashSaved } = useSaveFlash()
const key = ref(settings.config.desktopAwareness.jevApiKey)
const cooldown = ref(settings.config.desktopAwareness.cooldownSeconds)
const dirty = computed(() => key.value.trim() !== settings.config.desktopAwareness.jevApiKey
  || cooldown.value !== settings.config.desktopAwareness.cooldownSeconds)
watch(() => settings.config.desktopAwareness.jevApiKey, next => { key.value = next })
watch(() => settings.config.desktopAwareness.cooldownSeconds, next => { cooldown.value = next })

async function save(): Promise<void> {
  if (!dirty.value || settings.moduleBusy.desktopAwareness) return
  settings.moduleError.desktopAwareness = ''
  settings.moduleBusy.desktopAwareness = true
  try {
    await settings.saveDesktopAwareness({ ...settings.config.desktopAwareness, jevApiKey: key.value.trim(), cooldownSeconds: cooldown.value })
    key.value = settings.config.desktopAwareness.jevApiKey
    flashSaved()
  } catch { settings.moduleError.desktopAwareness = 'Could not save settings.' }
  finally { settings.moduleBusy.desktopAwareness = false }
}
</script>

<template>
  <form class="form awareness-form" @submit.prevent="save">
    <label class="field long-label">
      <span class="label">{{ t('TypeSafe / Jev API Key') }}</span>
      <input v-model="key" type="password" placeholder="sk-…" autocomplete="off" />
    </label>
    <details class="advanced-settings">
      <summary>{{ t('Advanced settings') }}</summary>
      <label class="field long-label">
        <span class="label">{{ t('Autonomous delivery cooldown') }} <output>{{ cooldown }} s</output></span>
        <input v-model.number="cooldown" type="range" min="10" max="300" step="5" :aria-label="t('Desktop Awareness cooldown')" />
      </label>
      <div v-if="hasWorkspaceBridge" class="field workspace-row">
        <span class="label">{{ t('Workspace folder (read-only)') }}</span>
        <div class="workspace-controls">
          <span class="workspace-status">{{ stage.workspaceRootActive ? stage.workspaceRootName : t('Off') }}</span>
          <button type="button" class="btn workspace-btn" @click="chooseWorkspace">{{ t('Choose folder') }}</button>
          <button v-if="stage.workspaceRootActive" type="button" class="btn workspace-btn" @click="revokeWorkspace">{{ t('Revoke') }}</button>
        </div>
      </div>
      <p v-if="workspaceError" class="status error" role="status">{{ t(workspaceError) }}</p>
    </details>
    <div class="actions">
      <p v-if="saved" class="status saved" role="status">{{ t('Saved.') }}</p>
      <button type="submit" class="btn primary" :disabled="settings.moduleBusy.desktopAwareness || !dirty">{{ t('Save') }}</button>
    </div>
  </form>
</template>

<style scoped>
.awareness-form { gap: .65rem }
.advanced-settings label { margin-top: .5rem }
.advanced-settings output { color: var(--muted); white-space: nowrap }
input[type="range"] { width: 100%; margin: 0 }
.actions .status { margin: 0 }
.advanced-settings .workspace-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: .5rem }
.workspace-row .label { flex: none; white-space: nowrap }
.workspace-controls { display: flex; align-items: center; gap: 8px; min-width: 0 }
.workspace-status { color: var(--muted); font-size: .875rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.workspace-btn { min-height: 28px; padding: 3px 10px; font-size: .82rem }
</style>
