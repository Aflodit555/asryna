<script setup lang="ts">
import { t } from '../i18n'
import { nextTick, ref, watch } from 'vue'

import type { DisplayMessage } from '../stores/stage'

const props = defineProps<{
  messages: DisplayMessage[]
}>()

const container = ref<HTMLElement>()

watch(
  [
    () => props.messages,
    () => props.messages.length,
    () => props.messages.at(-1)?.content,
  ],
  async () => {
    await nextTick()
    container.value?.scrollTo({
      top: container.value.scrollHeight,
      behavior: 'auto',
    })
  },
  { immediate: true },
)
</script>

<template>
  <div ref="container" class="messages">
    <p v-if="messages.length === 0" class="empty">{{ t('Asryna is waiting. Say hello.') }}</p>
    <div
      v-for="(message, index) in messages"
      :key="index"
      class="message"
      :class="`is-${message.role}`"
    >
      <template v-if="message.role === 'assistant'">
        <div class="assistant-bubble">
          <span class="bubble-tag" aria-hidden="true">ASRYNA</span>
          <svg class="bubble-tail-left" width="11" height="16" viewBox="0 0 11 16" aria-hidden="true">
            <polygon points="11,1 11,15 1.5,8" class="tail-fill" />
            <polyline points="10.25,1.25 1.5,8 10.25,14.75" class="tail-stroke" />
          </svg>
          <div class="content">
            <p class="text">{{ message.content }}</p>
          </div>
        </div>
      </template>

      <template v-else>
        <span class="role">{{ t(message.role === 'user' ? 'You' : 'Error') }}</span>
        <p class="content text">{{ message.role === 'error' ? t(message.content) : message.content }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.messages {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 4px 6px 8px 2px;
}

.empty {
  margin: auto;
  padding: 8px 14px;
  border: var(--border-solid);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-size: .9rem;
  font-weight: 600;
  box-shadow: var(--shadow-hard-xs);
}

.message {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  max-width: 100%;
  animation: pop-in var(--motion-fast) var(--ease-snap) both;
}

.message.is-user {
  align-items: flex-end;
}

.role {
  font-family: var(--font-mono);
  font-size: .72rem;
  font-weight: 700;
  letter-spacing: .04em;
  color: var(--color-ink-muted);
  padding-inline: 2px;
}

/* Assistant bubble: seamless left-pointing tail + unified hard drop-shadow + corner halftone */
.assistant-bubble {
  position: relative;
  max-width: 92%;
  padding-top: 9px;
  padding-left: 9px;
  filter: var(--shadow-drop-hard);
}

.bubble-tail-left {
  position: absolute;
  left: 0;
  top: 23px;
  display: block;
  pointer-events: none;
  z-index: 2;
}
.tail-fill {
  fill: var(--color-surface);
}
.tail-stroke {
  fill: none;
  stroke: var(--color-border);
  stroke-width: 1.5;
  stroke-linejoin: miter;
  stroke-linecap: square;
}

.assistant-bubble .content {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px 16px;
  border: var(--border-solid);
  border-radius: 12px;
  background: var(--color-surface);
  color: var(--color-ink);
  overflow: hidden;
}

.assistant-bubble .content::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background-image: radial-gradient(circle, var(--color-halftone-bubble) 1.3px, transparent 1.4px);
  background-size: 6px 6px;
  -webkit-mask-image: radial-gradient(circle at 100% 100%, #000 0%, rgb(0 0 0 / 0.5) 26%, transparent 56%);
  mask-image: radial-gradient(circle at 100% 100%, #000 0%, rgb(0 0 0 / 0.5) 26%, transparent 56%);
}

.bubble-tag {
  position: absolute;
  top: 0;
  left: 25px;
  z-index: 3;
  display: inline-block;
  padding: 1px 6px;
  border: var(--border-hairline);
  border-radius: var(--radius-xs);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: .08em;
  line-height: 1.35;
  user-select: none;
}

.text {
  position: relative;
  z-index: 1;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: normal;
}

/* User bubble: slightly deeper warm paper tone, crisp border + hard shadow */
.is-user .content {
  max-width: 88%;
  padding: 10px 14px;
  border: var(--border-solid);
  border-radius: 12px;
  background: var(--color-bubble-user);
  color: var(--color-ink);
  box-shadow: var(--shadow-hard-sm);
}

/* Error bubble */
.is-error .content {
  max-width: 90%;
  padding: 10px 14px;
  border: var(--border-w) solid var(--color-danger);
  border-radius: 10px;
  background: var(--color-danger-soft);
  color: var(--color-danger);
  box-shadow: var(--shadow-hard-xs);
}
</style>
