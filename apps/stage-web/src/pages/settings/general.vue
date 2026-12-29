<script setup lang="ts">
import { language, setLanguage, t, type Language } from '../../i18n'
import SettingsDossier from '../../components/settings/SettingsDossier.vue'
import SettingsSelect from '../../components/settings/SettingsSelect.vue'
import { computed, onUnmounted, ref } from 'vue'
const updates = window.aislingDesktop?.updates
const update = ref<DesktopUpdateState>()
const messages: Record<DesktopUpdateState['phase'], string> = {
  idle: '', disabled: 'Updates require the Windows installer.', checking: 'Checking for updates…',
  current: 'You’re up to date.', available: 'New version', downloading: 'Downloading…',
  ready: 'Download complete', preparing: 'Preparing to restart…', launching: 'Starting installer…',
  recovering: 'Restoring services…', checkFailed: 'Update check failed.',
  downloadFailed: 'Download failed.', prepareFailed: 'Could not safely restart. Try again.',
  installFailed: 'Could not start the installer. Check again.', restartRequired: 'Please restart Asryna manually.',
}
const action = computed(() => {
  switch (update.value?.phase) {
    case 'idle': case 'current': case 'checkFailed': case 'installFailed': return 'check'
    case 'available': case 'downloadFailed': return 'download'
    case 'ready': case 'prepareFailed': return 'install'
    default: return undefined
  }
})
const labels = { check: 'Check for updates', download: 'Download now', install: 'Restart and update' }
const bridgeError = ref(false)
async function request(action: keyof typeof labels | 'status') {
  bridgeError.value = false
  try { await updates?.request(action) }
  catch { bridgeError.value = true }
}
if (updates) {
  onUnmounted(updates.onState(state => { update.value = state }))
  void request('status')
}
const error = ref('')
function changeLanguage(next: string) {
  error.value = ''
  try { setLanguage(next as Language) } catch { error.value = 'Could not save settings.' }
}
</script>

<template>
  <SettingsDossier code="00" title="General" accent="pop">
    <div class="form">
      <div class="field">
        <span class="label">{{ t('Language') }}</span>
        <SettingsSelect :model-value="language" :options="[{ value: 'en', label: 'English' }, { value: 'zh-CN', label: '简体中文' }]" :label="t('Language')" @update:model-value="changeLanguage" />
      </div>
      <div v-if="update" class="field">
        <span class="label">{{ t('Current version') }}　v{{ update.version }}</span>
        <div class="update-controls" aria-live="polite">
          <span v-if="messages[update.phase]">{{ t(messages[update.phase]) }}<template v-if="update.next"> v{{ update.next }}</template></span>
          <button v-if="action" type="button" class="btn" @click="request(action)">{{ t(labels[action]) }}</button>
          <template v-if="update.phase === 'downloading'">
            <progress :aria-label="t('Downloading…')" max="100" :value="update.percent" />
            <span v-if="update.percent != null">{{ update.percent }}%</span>
          </template>
        </div>
      </div>
      <p v-if="bridgeError" class="error" role="alert">{{ t('Update status unavailable.') }}
        <button type="button" class="btn" @click="request('status')">{{ t('Retry') }}</button>
      </p>
    </div>
    <p v-if="error" class="error" role="status">{{ t(error) }}</p>
  </SettingsDossier>
</template>

<style scoped>
.form .field > .update-controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
  max-width: none;
  font-size: .85rem;
  color: var(--color-ink-muted);
}
progress { width: 8rem; max-width: 100%; accent-color: var(--color-accent) }
</style>
