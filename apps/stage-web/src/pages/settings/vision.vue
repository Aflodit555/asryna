<script setup lang="ts">
import VisionForm from '../../components/settings/VisionForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import SettingsDossier from '../../components/settings/SettingsDossier.vue'
import { useSettingsStore } from '../../stores/settings'
const settings = useSettingsStore()
</script>

<template>
  <SettingsDossier code="03" title="Vision fallback">
    <ModuleToggle label="Enable Vision fallback" :enabled="settings.config.vision.enabled" :disabled="settings.moduleBusy.vision" :status="settings.moduleError.vision" @change="settings.setModuleEnabled('vision', $event)" />
    <VisionForm />
  </SettingsDossier>
</template>
