<script setup lang="ts">
import SpeechForm from '../../components/settings/SpeechForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import SettingsDossier from '../../components/settings/SettingsDossier.vue'
import { useSettingsStore } from '../../stores/settings'
const settings = useSettingsStore()
</script>

<template>
  <SettingsDossier code="02" title="Speech">
    <ModuleToggle label="Enable voice output" :enabled="settings.config.speech.enabled" :disabled="settings.moduleBusy.speech" @change="settings.setModuleEnabled('speech', $event)" />
    <SpeechForm />
  </SettingsDossier>
</template>
