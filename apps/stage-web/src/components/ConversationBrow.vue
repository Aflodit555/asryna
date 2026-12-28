<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import type { ConversationSession } from '../conversation/conversation-store'
import Icon from './Icon.vue'
import { t, language } from '../i18n'
import { DEFAULT_SESSION_TITLE } from '../conversation/conversation-store'

const props = defineProps<{
  sessions: ConversationSession[]
  activeId: string
}>()

const emit = defineEmits<{
  (event: 'select', id: string): void
  (event: 'delete', id: string): void
}>()

const open = ref(false)
const root = ref<HTMLElement>()

function onDocumentClick(event: MouseEvent): void {
  if (root.value && !root.value.contains(event.target as Node))
    open.value = false
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onUnmounted(() => document.removeEventListener('click', onDocumentClick))

const activeTitle = computed(() => (
  props.sessions.find(session => session.id === props.activeId)?.title ?? DEFAULT_SESSION_TITLE
))

function formatTime(timestamp: number): string {
  if (!timestamp) return '—'
  const date = new Date(timestamp)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  return sameDay
    ? date.toLocaleTimeString(language.value, { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString(language.value)
}
</script>

<template>
  <div ref="root" class="brow">
    <button type="button" class="trigger" :aria-expanded="open" @click="open = !open">
      <span class="title">{{ t(activeTitle) }}</span>
      <Icon name="chevron" :size="16" />
    </button>

    <div v-if="open" class="pop menu">
      <div
        v-for="session in sessions"
        :key="session.id"
        class="item"
        :class="{ active: session.id === activeId }"
        @click="emit('select', session.id); open = false"
      >
        <span class="item-title">{{ t(session.title) }}</span>
        <span class="time">{{ formatTime(session.updatedAt) }}</span>
        <button
          type="button"
          class="delete"
          :title="t('Delete conversation')"
          :aria-label="t('Delete conversation')"
          @click.stop="emit('delete', session.id)"
        >
          <Icon name="trash" :size="15" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.brow { position: relative }
.trigger { display: flex; align-items: center; gap: 6px; max-width: 100%; padding: 5px 10px; border: var(--border-solid); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-ink); font-weight: 700; font-size: .88rem; box-shadow: var(--shadow-hard-xs); transition: transform var(--motion-snap) var(--ease-snap) }
.trigger:focus-visible { outline-offset: -2px }
.trigger:hover, .trigger[aria-expanded="true"] { background: var(--color-surface-hover) }
.trigger:active { transform: translate(var(--press-x), var(--press-y)); box-shadow: var(--shadow-hard-none) }
.trigger svg { flex: none }
.title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.menu { position: absolute; top: calc(100% + 6px); left: 0; right: 0; z-index: 20; display: flex; flex-direction: column; gap: 2px; max-height: min(60vh, 400px); overflow: hidden auto; padding: var(--space-1) }
.item { display: flex; align-items: center; gap: .75rem; padding: 7px 10px; border: var(--border-w) solid transparent; border-radius: var(--radius-xs); cursor: pointer }
.item:hover { background: var(--color-surface-hover); border-color: var(--color-border) }
.item.active { background: var(--color-accent-soft); color: var(--color-accent-soft-ink, var(--color-accent-ink)); border-color: var(--color-border); font-weight: 700 }
.item-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.time { flex: none; color: var(--color-ink-muted); font-family: var(--font-mono); font-size: .74rem; font-variant-numeric: tabular-nums }
.delete { flex: none; width: 26px; height: 26px; margin: -4px 0; display: flex; align-items: center; justify-content: center; padding: 0; border: 1px solid transparent; border-radius: var(--radius-xs); background: none; color: var(--color-ink-muted); opacity: 0 }
.item:hover .delete, .delete:focus-visible { opacity: 1 }
.delete:hover { color: var(--color-danger); background: var(--color-danger-soft); border-color: var(--color-danger) }
</style>
