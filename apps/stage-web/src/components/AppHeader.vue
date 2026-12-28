<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

import { t } from '../i18n'
import { toggleTheme } from '../theme'

const desktopBridge = typeof window === 'undefined' ? undefined : window.aislingDesktop
const hasDesktopMode = Boolean(desktopBridge?.enterDesktopMode)
const hasWindowControls = Boolean(desktopBridge?.windowControls)
const isMaximized = ref(false)
let stopWindowStateListener: (() => void) | undefined

function enterDesktopMode(): void {
  desktopBridge?.enterDesktopMode?.()
}

function minimizeWindow(): void {
  desktopBridge?.windowControls?.minimize()
}

function toggleMaximizeWindow(): void {
  desktopBridge?.windowControls?.toggleMaximize()
}

function closeWindow(): void {
  desktopBridge?.windowControls?.close()
}

onMounted(async () => {
  const controls = desktopBridge?.windowControls
  if (!controls) return
  stopWindowStateListener = controls.onStateChange((state) => {
    isMaximized.value = state.maximized
  })
  try {
    const state = await controls.getState()
    isMaximized.value = state.maximized
  }
  catch {
    // Ignore transient window state lookup failures during shutdown.
  }
})

onUnmounted(() => {
  stopWindowStateListener?.()
})
</script>

<template>
  <header class="app-header">
    <div class="header-left">
      <span class="brand-tag" aria-hidden="true">ASRYNA</span>
      <span class="brand-sep" aria-hidden="true" />
      <nav class="header-nav" :aria-label="t('Navigation')">
        <RouterLink class="nav-btn" to="/">{{ t('Stage') }}</RouterLink>
        <RouterLink class="nav-btn" to="/settings">{{ t('Settings') }}</RouterLink>
      </nav>
    </div>

    <div class="header-drag-space" aria-hidden="true" />

    <div class="header-right">
      <div class="header-tools">
        <button
          type="button"
          class="tool-btn theme-toggle"
          :aria-label="t('Toggle theme')"
          :title="t('Toggle theme')"
          @click="toggleTheme"
        />

        <button
          v-if="hasDesktopMode"
          type="button"
          class="tool-btn"
          :aria-label="t('Desktop Mode')"
          :title="t('Desktop Mode')"
          @click="enterDesktopMode"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="2.25" width="12" height="8.75" rx="1.5" />
            <path d="M5.5 13.75h5" />
            <rect x="8.3" y="5.6" width="3.7" height="3.4" rx="0.6" fill="currentColor" stroke="none" />
          </svg>
        </button>
      </div>

      <div v-if="hasWindowControls" class="window-controls">
        <button
          type="button"
          class="win-btn"
          :aria-label="t('Minimize')"
          :title="t('Minimize')"
          @click="minimizeWindow"
        >
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true">
            <path d="M2 6h8" />
          </svg>
        </button>

        <button
          type="button"
          class="win-btn"
          :aria-label="isMaximized ? t('Restore') : t('Maximize')"
          :title="isMaximized ? t('Restore') : t('Maximize')"
          @click="toggleMaximizeWindow"
        >
          <svg v-if="isMaximized" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="3.8" width="6.2" height="6.2" rx="0.8" />
            <path d="M4.2 3.8V2.5a.8.8 0 0 1 .8-.8h4.5a.8.8 0 0 1 .8.8V7a.8.8 0 0 1-.8.8H8.2" />
          </svg>
          <svg v-else viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" aria-hidden="true">
            <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" />
          </svg>
        </button>

        <button
          type="button"
          class="win-btn win-btn-close"
          :aria-label="t('Close')"
          :title="t('Close')"
          @click="closeWindow"
        >
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true">
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
          </svg>
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
/* Do NOT set `contain: layout` or `-webkit-app-region: drag` on the outer bar:
   in Electron BaseWindow/WebContentsView on Windows, `contain: layout` breaks
   child `no-drag` hit-testing and swallows clicks on header buttons. */
.app-header {
  position: relative;
  z-index: 20;
  display: flex;
  align-items: center;
  flex: none;
  height: var(--header-height);
  padding: 0 var(--space-3) 0 var(--space-5);
  background-color: var(--color-bg-subtle);
  background-image: var(--pattern-stripe);
  border-bottom: var(--border-solid);
  user-select: none;
}

.header-left {
  display: flex;
  align-items: center;
  flex: none;
}

.brand-tag {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border: var(--border-solid);
  border-radius: var(--radius-xs);
  background: var(--color-pop);
  border-color: var(--color-sticker-border, var(--color-border));
  color: var(--color-pop-ink);
  font-family: var(--font-mono);
  font-size: .74rem;
  font-weight: 800;
  letter-spacing: .08em;
  line-height: 1.3;
  box-shadow: var(--shadow-hard-xs);
  transform: skewX(-8deg);
  user-select: none;
  -webkit-app-region: drag;
}

/* 16px total visual separation with a faint, inset vertical divider */
.brand-sep {
  width: 1px;
  height: 18px;
  margin-inline: 8px;
  background: var(--color-border-dashed);
  flex: none;
  -webkit-app-region: drag;
}

.header-nav {
  display: flex;
  align-items: center;
  gap: 10px;
  -webkit-app-region: no-drag;
}

.nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  min-width: 84px;
  padding: 0 16px;
  border-radius: var(--radius-sm);
  border: var(--border-solid);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-size: .88rem;
  font-weight: 700;
  letter-spacing: .01em;
  line-height: 1;
  white-space: nowrap;
  box-shadow: var(--shadow-hard-xs);
  -webkit-app-region: no-drag;
  transition: transform var(--motion-snap) var(--ease-snap);
}

.nav-btn:hover:not(.router-link-active) {
  color: var(--color-ink);
  background: var(--color-surface-hover);
}

.nav-btn:active {
  transform: translate(1px, 1px);
  box-shadow: var(--shadow-hard-none);
}

.nav-btn.router-link-active {
  color: var(--color-accent-ink);
  background: var(--color-accent);
  border-color: var(--color-sticker-border, var(--color-border));
  box-shadow: var(--shadow-hard-xs);
}

.header-drag-space {
  flex: 1;
  min-width: 24px;
  height: 100%;
  -webkit-app-region: drag;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 24px;
  flex: none;
  -webkit-app-region: no-drag;
}

.header-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  -webkit-app-region: no-drag;
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: var(--radius-sm);
  border: var(--border-solid);
  background: var(--color-surface);
  color: var(--color-ink);
  box-shadow: var(--shadow-hard-xs);
  -webkit-app-region: no-drag;
  transition: transform var(--motion-snap) var(--ease-snap);
}

.tool-btn:hover {
  color: var(--color-ink);
  background: var(--color-surface-hover);
}

.tool-btn:active {
  transform: translate(1px, 1px);
  box-shadow: var(--shadow-hard-none);
}

.theme-toggle::before {
  content: '';
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid var(--color-ink);
  background: var(--toggle-fill);
}

.theme-toggle:hover::before {
  background: var(--toggle-preview);
}

.window-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  -webkit-app-region: no-drag;
}

.win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-ink-muted);
  box-shadow: none;
  -webkit-app-region: no-drag;
}

.win-btn:hover {
  color: var(--color-ink);
  background: var(--color-win-hover);
}

.win-btn:active {
  transform: translate(1px, 1px);
}

.win-btn-close:hover {
  color: var(--color-danger-ink, #FAF7F0);
  background: var(--color-danger);
}
</style>
