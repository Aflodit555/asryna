<script setup lang="ts">
import { t } from '../../i18n'
import SpeechForm from '../../components/settings/SpeechForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import { useSettingsStore } from '../../stores/settings'
const settings = useSettingsStore()
</script>

<template>
  <div class="settings-module">
    <h2 class="page-title">{{ t('Speech') }}</h2>
    <p class="page-sub">{{ t('Choose Asryna’s voice.') }}</p>
    <ModuleToggle label="Enable voice output" :enabled="settings.config.speech.enabled" :disabled="settings.moduleBusy.speech" :status="settings.moduleError.speech" @change="settings.setModuleEnabled('speech', $event)" />

    <SpeechForm />
  </div>
</template>
