<script setup lang="ts">
import { t } from '../i18n'
import { RouterLink, RouterView } from 'vue-router'

const pages = [
  { kind: 'consciousness', name: 'Consciousness', code: '01' },
  { kind: 'speech', name: 'Speech', code: '02' },
  { kind: 'vision', name: 'Vision', code: '03' },
  { kind: 'web-search', name: 'Web Search', code: '04' },
  { kind: 'memory', name: 'Memory', code: '05' },
  { kind: 'desktop-awareness', name: 'Desktop Awareness', code: '06' },
]
</script>

<template>
  <div class="settings">
    <aside class="settings-nav" :aria-label="t('Settings')">
      <div class="nav-deck">
        <div class="nav-deck-head" aria-hidden="true">
          <span class="nav-deck-kicker">SYSTEM // CFG</span>
          <span class="nav-deck-dot" />
        </div>

        <div class="nav-deck-body">
          <RouterLink class="nav-item" to="/settings/general">
            <span class="nav-code" aria-hidden="true">00</span>
            <span class="nav-label">{{ t('General') }}</span>
          </RouterLink>

          <div class="group-title">
            <span>{{ t('Modules') }}</span>
          </div>

          <RouterLink
            v-for="module in pages"
            :key="module.kind"
            class="nav-item"
            :to="`/settings/${module.kind}`"
          >
            <span class="nav-code" aria-hidden="true">{{ module.code }}</span>
            <span class="nav-label">{{ t(module.name) }}</span>
          </RouterLink>
        </div>
      </div>
    </aside>

    <main class="settings-content">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
/* Flex parent with align-items: flex-start guarantees both columns start on the exact same top Y baseline. */
.settings {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  scroll-padding-top: 3.5rem;
  display: flex;
  align-items: flex-start;
  gap: var(--space-8);
  padding: var(--space-6) var(--space-6) var(--space-8);
  background: var(--color-bg);
}

.settings-nav {
  flex: 0 0 var(--sidebar-width);
  position: sticky;
  top: 0;
  margin-top: 0;
  padding-top: 0;
}

.nav-deck {
  margin: 0;
  padding: 0;
  border: var(--border-solid);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-hard-md);
  overflow: hidden;
}

.nav-deck-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: var(--settings-tab-height);
  padding: 0 var(--space-3);
  border-bottom: var(--border-solid);
  background-color: var(--color-bg-subtle);
  background-image: var(--pattern-halftone);
  background-size: var(--pattern-halftone-size);
  user-select: none;
}

.nav-deck-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: var(--space-2) var(--space-3) var(--space-3);
}

.nav-deck-kicker {
  font-family: var(--font-mono);
  font-size: .72rem;
  font-weight: 800;
  letter-spacing: .09em;
  color: var(--color-ink-muted);
}

.nav-deck-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  border: var(--border-solid);
  border-color: var(--color-sticker-border, var(--color-border));
  background: var(--color-pop);
  box-shadow: var(--shadow-indicator, none);
}

.group-title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-3) 0 var(--space-1);
  padding: 0 var(--space-2);
  color: var(--color-ink-muted);
  font-family: var(--font-mono);
  font-size: .75rem;
  font-weight: 800;
  letter-spacing: .08em;
  text-transform: uppercase;
  user-select: none;
}

.group-title::after {
  content: '';
  flex: 1;
  height: 1.5px;
  background: var(--color-border-soft);
}

/* Zero-lag hover/active: instant color snap (0ms), crisp 60ms physical press. */
.nav-item {
  scroll-margin-top: -3.5rem;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  border: var(--border-w) solid transparent;
  font-weight: 600;
  color: var(--color-ink-muted);
  white-space: nowrap;
  box-shadow: var(--shadow-hard-none);
  transition: transform var(--motion-snap) var(--ease-snap);
}

.nav-code {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 20px;
  flex: none;
  border-radius: 3px;
  border: 1px solid var(--color-border-soft);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-family: var(--font-mono);
  font-size: .72rem;
  font-weight: 700;
  line-height: 1;
}

.nav-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-item:hover:not(.router-link-exact-active) {
  color: var(--color-ink);
  background: var(--color-surface-hover);
  border-color: var(--color-border);
}

.nav-item:hover:not(.router-link-exact-active) .nav-code {
  border-color: var(--color-border);
  background: var(--color-pop-soft);
  color: var(--color-ink);
}

.nav-item:active {
  transform: translate(var(--press-x), var(--press-y));
  box-shadow: var(--shadow-hard-none);
}

/* Inset ring: avoids clipping near deck border */
.nav-item:focus-visible {
  outline-offset: -2px;
}

.nav-item.router-link-exact-active {
  color: var(--color-accent-ink);
  background: var(--color-accent);
  border-color: var(--color-sticker-border, var(--color-border));
  box-shadow: var(--shadow-hard-xs);
  font-weight: 700;
}

.nav-item.router-link-exact-active .nav-code {
  border-color: var(--color-sticker-border, var(--color-border));
  background: var(--color-active-code-bg, var(--color-surface));
  color: var(--color-active-code-ink, var(--color-ink));
}

.settings-content {
  flex: 1 1 0;
  max-width: var(--settings-max-width);
  min-width: 0;
  margin-top: 0;
  padding-top: 0;
  position: relative;
}

@media (max-width: 780px) {
  .settings {
    flex-direction: column;
    gap: var(--space-5);
  }
  .settings-nav {
    position: static;
    flex: none;
    width: 100%;
  }
  .settings-content {
    width: 100%;
  }
}
</style>
