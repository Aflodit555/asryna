<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterView, useRouter } from 'vue-router'

import { useSettingsStore } from './stores/settings'
import { DESKTOP_POLL_MS } from './runtime/autonomous'
import { useStageStore } from './stores/stage'
import AppHeader from './components/AppHeader.vue'
import DesktopSurface from './components/DesktopSurface.vue'

const router = useRouter()
const settings = useSettingsStore()
const stage = useStageStore()
const mode = ref<'stage' | 'desktop'>('stage')
let stopModeListener: (() => void) | undefined
let clearReturnFocus: (() => void) | undefined
watch(mode, next => document.body.classList.toggle('desktop-mode', next === 'desktop'), { immediate: true })
let observationTimer: ReturnType<typeof setInterval> | undefined
const stopAwarenessWatch = watch(() => stage.autonomous.enabled, (enabled) => {
  clearInterval(observationTimer)
  observationTimer = enabled ? setInterval(() => void stage.tickAutonomous(), DESKTOP_POLL_MS) : undefined
}, { flush: 'sync' })
const interactionEvents = ['pointerdown', 'keydown', 'input', 'wheel'] as const
let lastInteractionNotedAt = 0
function onInteraction(event: Event): void {
  if (!event.isTrusted) return
  if (event instanceof KeyboardEvent && event.key === 'Escape') stage.cancelEnvironmentRequest()
  const now = performance.now()
  if (now - lastInteractionNotedAt >= 400) {
    lastInteractionNotedAt = now
    stage.noteHumanInteraction()
  }
}

function suppressInitialStageFocus(): void {
  clearReturnFocus?.()
  const blurActive = () => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body)
      active.blur()
  }
  const onFocusIn = (event: FocusEvent) => {
    if (event.target instanceof HTMLElement)
      event.target.blur()
  }
  const stop = () => {
    clearTimeout(timer)
    window.removeEventListener('focusin', onFocusIn, true)
    window.removeEventListener('keydown', stop, true)
    window.removeEventListener('pointerdown', stop, true)
    clearReturnFocus = undefined
  }
  window.addEventListener('focusin', onFocusIn, true)
  window.addEventListener('keydown', stop, true)
  window.addEventListener('pointerdown', stop, true)
  const timer = setTimeout(stop, 200)
  clearReturnFocus = stop
  void nextTick(blurActive)
}

onMounted(async () => {
  if (window.aislingDesktop?.getMode) {
    let modeRevision = 0
    stopModeListener = window.aislingDesktop.onModeChange(async (next) => {
      const ticket = ++modeRevision
      if (next === 'desktop') {
        mode.value = next
        if (router.currentRoute.value.path !== '/')
          void router.replace('/')
        return
      }
      if (router.currentRoute.value.path !== '/')
        await router.push('/')
      if (ticket !== modeRevision) return
      mode.value = next
      suppressInitialStageFocus()
    })
    mode.value = await window.aislingDesktop.getMode()
  }
  // Restore the saved provider config so the Stage is usable after a refresh.
  await settings.load()
  stage.refreshDesktopBridgeStatus()
  await stage.restoreDesktopAwareness()
  for (const event of interactionEvents)
    window.addEventListener(event, onInteraction, { capture: true, passive: true })
})

onUnmounted(() => {
  document.body.classList.remove('desktop-mode')
  clearReturnFocus?.()
  stopModeListener?.()
  clearInterval(observationTimer)
  stopAwarenessWatch()
  void stage.setDesktopAwarenessEnabled(false, false)
  for (const event of interactionEvents)
    window.removeEventListener(event, onInteraction, true)
})
</script>

<template>
  <DesktopSurface v-if="mode === 'desktop'" />
  <template v-else>
    <AppHeader />
    <RouterView />
  </template>
</template>
