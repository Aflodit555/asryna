<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DESKTOP_COOLDOWN_MAX, DESKTOP_COOLDOWN_MIN, DESKTOP_COOLDOWN_STEP } from '@aisling/core'
import { t } from '../../i18n'
import { useSaveFlash } from '../../composables/use-save-flash'
import { useSettingsStore } from '../../stores/settings'
import { useStageStore } from '../../stores/stage'

const settings = useSettingsStore()
const stage = useStageStore()
const workspaceError = ref('')
const hasWorkspaceBridge = computed(() => typeof window !== 'undefined' && !!window.aislingDesktop?.workspaceFiles?.chooseRoot)

async function chooseWorkspace() {
  if (!hasWorkspaceBridge.value) return
  workspaceError.value = ''
  try { await stage.chooseWorkspaceRoot() } catch { workspaceError.value = 'Could not save settings.' }
}

async function revokeWorkspace() {
  if (!hasWorkspaceBridge.value) return
  workspaceError.value = ''
  try { await stage.setWorkspaceRoot(null) } catch { workspaceError.value = 'Could not save settings.' }
}

const { saved, flashSaved } = useSaveFlash()
const key = ref(settings.config.desktopAwareness.jevApiKey)
const cooldown = ref(settings.config.desktopAwareness.cooldownSeconds)
const sliderCooldown = computed(() => Math.min(DESKTOP_COOLDOWN_MAX, Math.max(DESKTOP_COOLDOWN_MIN, cooldown.value)))
const legacyCooldownPreserved = computed(() => cooldown.value > DESKTOP_COOLDOWN_MAX)
const cooldownPct = computed(() => `${Math.max(0, Math.min(100, ((sliderCooldown.value - DESKTOP_COOLDOWN_MIN) / (DESKTOP_COOLDOWN_MAX - DESKTOP_COOLDOWN_MIN)) * 100))}%`)
const cooldownTicks = [0, 1, 2, 3, 4, 5, 6]
const dirty = computed(() => key.value.trim() !== settings.config.desktopAwareness.jevApiKey
  || cooldown.value !== settings.config.desktopAwareness.cooldownSeconds)

watch(() => settings.config.desktopAwareness.jevApiKey, next => { key.value = next })
watch(() => settings.config.desktopAwareness.cooldownSeconds, next => { cooldown.value = next })

function onCooldownInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value))
    cooldown.value = value
}

async function save(): Promise<void> {
  if (!dirty.value || settings.moduleBusy.desktopAwareness) return
  settings.moduleError.desktopAwareness = ''
  settings.moduleBusy.desktopAwareness = true
  try {
    await settings.saveDesktopAwareness({
      ...settings.config.desktopAwareness,
      jevApiKey: key.value.trim(),
      cooldownSeconds: cooldown.value,
    })
    key.value = settings.config.desktopAwareness.jevApiKey
    cooldown.value = settings.config.desktopAwareness.cooldownSeconds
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

    <label class="field long-label">
      <span class="label">{{ t('Autonomous delivery cooldown') }}</span>
      <div class="pop-range-wrap">
        <div class="pop-range-track">
          <input
            :value="sliderCooldown"
            type="range"
            class="pop-range"
            :min="DESKTOP_COOLDOWN_MIN"
            :max="DESKTOP_COOLDOWN_MAX"
            :step="DESKTOP_COOLDOWN_STEP"
            :aria-label="t('Desktop Awareness cooldown')"
            :style="{ '--range-pct': cooldownPct }"
            @input="onCooldownInput"
          />
          <span class="pop-range-ticks" aria-hidden="true">
            <i v-for="tick in cooldownTicks" :key="tick" :class="{ major: tick % 2 === 0 }" />
          </span>
        </div>
        <output class="pop-range-value">{{ cooldown }}s</output>
      </div>
    </label>

    <p v-if="legacyCooldownPreserved" class="field-hint" role="status">
      {{ t('Saved legacy cooldown exceeds the 180s limit and stays active until adjusted.') }}
    </p>

    <details class="advanced-settings">
      <summary>
        <span>{{ t('Advanced') }}</span>
        <span class="chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="advanced-fields">
        <div class="field workspace-row">
          <span class="label">{{ t('Workspace folder (read-only)') }}</span>
          <div class="workspace-controls">
            <span class="workspace-status">
              {{ !hasWorkspaceBridge ? t('Unavailable') : stage.workspaceRootActive ? stage.workspaceRootName : t('Off') }}
            </span>
            <button type="button" class="btn workspace-btn" :disabled="!hasWorkspaceBridge" @click="chooseWorkspace">
              {{ t('Choose folder') }}
            </button>
            <button v-if="hasWorkspaceBridge && stage.workspaceRootActive" type="button" class="btn workspace-btn" @click="revokeWorkspace">
              {{ t('Revoke') }}
            </button>
          </div>
        </div>
        <p v-if="workspaceError" class="status error" role="status">{{ t(workspaceError) }}</p>
      </div>
    </details>

    <div class="actions">
      <p v-if="saved" class="status saved" role="status">{{ t('Saved.') }}</p>
      <button type="submit" class="btn primary" :disabled="settings.moduleBusy.desktopAwareness || !dirty">{{ t('Save') }}</button>
    </div>
  </form>
</template>

<style scoped>
.workspace-controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  min-width: 0;
}
.workspace-status {
  color: var(--color-ink-muted);
  font-size: .86rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workspace-btn {
  min-height: 30px;
  padding: 2px 10px;
  font-size: .82rem;
}
</style>
