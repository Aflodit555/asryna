<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../../i18n'
import ConsentDialog from '../../components/settings/ConsentDialog.vue'
import DesktopAwarenessForm from '../../components/settings/DesktopAwarenessForm.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import SettingsDossier from '../../components/settings/SettingsDossier.vue'
import { useSettingsStore } from '../../stores/settings'
import { useStageStore } from '../../stores/stage'

const settings = useSettingsStore()
const stage = useStageStore()
const agreement = ref<InstanceType<typeof ConsentDialog>>()
const reviewedRecipient = ref<string>()

const topics = computed(() => [
  { icon: '◈', title: 'What Asryna can see', description: t('Asryna can read text or capture an image of the app window you’re using, including the last verified window when you switch to Asryna. It can also read Windows playback information and use recent observations to follow your activity.') },
  { icon: '↗', title: 'Where that information goes', description: t('Observations are sampled and selected on this device. Selected window text, images, playback details or short context may be sent as needed to TypeSafe / Jev or your configured Chat Provider.') },
  { icon: '⌁', title: 'When Asryna speaks', description: t('Asryna can answer when you ask about your environment and may speak up when something is worth noticing.') },
  { icon: '⛨', title: 'You stay in control', description: t('Turn off desktop awareness at any time to stop new collection and sharing from this feature.') },
])

async function setEnabled(enabled: boolean, accept = false) {
  if (settings.moduleBusy.desktopAwareness) return
  settings.moduleError.desktopAwareness = ''
  settings.moduleBusy.desktopAwareness = true
  try {
    if (accept) {
      await settings.acceptDesktopAwarenessConsent(reviewedRecipient.value)
      agreement.value?.close()
    }
    await stage.setDesktopAwarenessEnabled(enabled)
    if (stage.autonomous.enabled !== enabled)
      settings.moduleError.desktopAwareness = stage.autonomous.error || 'Could not start module.'
  } catch (error) {
    settings.moduleError.desktopAwareness = error instanceof Error && [
      'Could not save settings.', 'The chat route changed. Review desktop awareness again.',
    ].includes(error.message) ? error.message : 'Could not start module.'
  } finally { settings.moduleBusy.desktopAwareness = false }
}

function toggle(enabled: boolean) {
  if (!enabled || settings.desktopAwarenessConsented) {
    void setEnabled(enabled)
    return
  }
  settings.moduleError.desktopAwareness = stage.desktopAwarenessIssue()
  if (settings.moduleError.desktopAwareness) return
  reviewedRecipient.value = settings.chatRecipient
  agreement.value?.open()
}

</script>

<template>
  <SettingsDossier code="06" title="Desktop Awareness" class="awareness-page">
    <ModuleToggle label="Enable desktop awareness" :enabled="settings.config.desktopAwareness.enabled"
      :disabled="!settings.loaded || settings.moduleBusy.desktopAwareness" :status="settings.moduleError.desktopAwareness" @change="toggle" />
    <DesktopAwarenessForm />

    <ConsentDialog
      ref="agreement"
      id="awareness-agreement"
      title="Let Asryna see what you’re doing"
      subtitle="Desktop awareness helps Asryna follow what is happening in the app you’re using and join the conversation at the right moment."
      :topics="topics"
      checkbox-label="I’ve read and agree to the desktop awareness description."
      :busy="settings.moduleBusy.desktopAwareness"
      :status="settings.moduleError.desktopAwareness"
      @confirm="setEnabled(true, true)"
    />
  </SettingsDossier>
</template>

<style scoped>
.awareness-page { max-width: var(--settings-max-width) }
</style>
