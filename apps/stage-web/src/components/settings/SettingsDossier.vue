<script setup lang="ts">
import { t } from '../../i18n'

defineProps<{
  code: string
  title: string
  accent?: 'mint' | 'pop'
}>()
</script>

<template>
  <section class="settings-module dossier-shell" :data-accent="accent ?? 'mint'">
    <div class="dossier-tab-row">
      <h2 class="dossier-tab">
        <span class="dossier-tab-bar" aria-hidden="true" />
        <span class="dossier-tab-code" aria-hidden="true">{{ code }} //</span>
        <span class="dossier-tab-name">{{ t(title) }}</span>
      </h2>
    </div>

    <div class="dossier-card">
      <div class="dossier-bg" aria-hidden="true">
        <span class="dossier-halftone" />
      </div>
      <div class="dossier-content">
        <slot />
      </div>
    </div>
  </section>
</template>

<style scoped>
.dossier-shell {
  width: 100%;
  max-width: var(--settings-max-width);
  margin: 0;
  padding: 0;
  filter: var(--shadow-drop-dossier);
}

.dossier-tab-row {
  display: flex;
  align-items: flex-end;
  margin: 0;
  padding: 0;
}

/* Stepped folder tab seamlessly fused into the main card top border; top edge aligns 0px with left nav deck */
.dossier-tab {
  position: relative;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: calc(var(--settings-tab-height) + 1.5px);
  margin: 0 0 -1.5px 0;
  padding: 0 22px 0 12px;
  font-family: var(--font-mono);
  font-size: .78rem;
  font-weight: 800;
  letter-spacing: .06em;
  color: var(--color-ink);
  user-select: none;
}

/* Pure CSS 1.2px mitered border on left, top, and chamfered right slope (open bottom fuses into card) */
.dossier-tab::before,
.dossier-tab::after {
  content: '';
  position: absolute;
  pointer-events: none;
  z-index: -1;
}
.dossier-tab::before {
  inset: 0;
  background: var(--color-border);
  clip-path: polygon(0 4px, 4px 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%);
}
.dossier-tab::after {
  inset: 1.2px 1.2px 0 1.2px;
  background: var(--color-surface);
  clip-path: polygon(0 3.2px, 3.2px 0, calc(100% - 9.4px) 0, 100% 9.4px, 100% 100%, 0 100%);
}

.dossier-tab-bar {
  width: 4px;
  height: 13px;
  border-radius: 1px;
  background: var(--color-accent);
  flex: none;
}
.dossier-shell[data-accent="pop"] .dossier-tab-bar {
  background: var(--color-pop);
}

.dossier-tab-code {
  color: var(--color-ink-muted);
}

.dossier-tab-name {
  font-family: var(--font-display);
  font-size: .82rem;
  font-weight: 800;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--color-ink);
}

/* Main floppy / dossier body: non-clipping content wrapper over chamfered border layer so dropdowns never clip */
.dossier-card {
  position: relative;
  min-width: 0;
}

.dossier-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
}

/* Outer 1.2px border layer with crisp 12px 45-degree top-right chamfer */
.dossier-bg::before {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--color-border);
  clip-path: polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% 100%, 0 100%);
}

/* Inner solid warm-paper fill layer */
.dossier-bg::after {
  content: '';
  position: absolute;
  inset: 1.2px;
  background: var(--color-surface);
  clip-path: polygon(0 0, calc(100% - 11.4px) 0, 100% 11.4px, 100% 100%, 0 100%);
}

/* Subtle bottom-right halftone print grain (6-7% opacity) */
.dossier-halftone {
  position: absolute;
  right: 1.5px;
  bottom: 1.5px;
  z-index: 1;
  width: 120px;
  height: 74px;
  background-image: radial-gradient(circle, var(--color-halftone-dossier) 1.25px, transparent 1.3px);
  background-size: 5.5px 5.5px;
  background-position: right bottom;
  -webkit-mask-image: radial-gradient(circle at 100% 100%, #000 0%, rgb(0 0 0 / 0.55) 28%, transparent 66%);
  mask-image: radial-gradient(circle at 100% 100%, #000 0%, rgb(0 0 0 / 0.55) 28%, transparent 66%);
}

.dossier-content {
  position: relative;
  z-index: 2;
  padding: 12px 20px;
}
</style>
