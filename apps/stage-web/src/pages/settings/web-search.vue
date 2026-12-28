<script setup lang="ts">
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import SettingsDossier from '../../components/settings/SettingsDossier.vue'
import { useSettingsStore } from '../../stores/settings'

const settings = useSettingsStore()

function toggle(enabled: boolean): void {
  if (enabled && settings.config.webSearch.providerType !== 'duckduckgo')
    void settings.saveWebSearch({ providerType: 'duckduckgo' }, true)
  else
    void settings.setModuleEnabled('webSearch', enabled)
}
</script>

<template>
  <SettingsDossier code="04" title="Web Search">
    <ModuleToggle
      label="Enable web search"
      :enabled="settings.config.webSearch.enabled"
      :disabled="settings.moduleBusy.webSearch"
      :status="settings.moduleError.webSearch"
      @change="toggle"
    />
  </SettingsDossier>
</template>
