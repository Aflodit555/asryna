<script setup lang="ts">
import { t } from '../i18n'
import { computed, ref } from 'vue'
import { recognizeInteractionPreference } from '../runtime/interaction-preference'

import Icon from './Icon.vue'

const props = defineProps<{
  disabled?: boolean
}>()

const emit = defineEmits<{
  (event: 'send', text: string): void
}>()

const draft = ref('')
const canSubmit = computed(() => Boolean(draft.value.trim()) && (!props.disabled || Boolean(recognizeInteractionPreference(draft.value))))

function submit(): void {
  const text = draft.value.trim()
  if (!canSubmit.value)
    return

  emit('send', text)
  draft.value = ''
}
</script>

<template>
  <form class="composer" @submit.prevent="submit">
    <textarea
      v-model="draft"
      rows="1"
      :placeholder="t('Say something to Asryna…')"
      @keydown.enter.exact.prevent="submit"
    />
    <button type="submit" class="icon-btn send" :aria-label="t('Send')" :disabled="!canSubmit">
      <Icon name="send" />
    </button>
  </form>
</template>

<style scoped>
.composer {
  display: flex;
  flex: 1;
  align-items: flex-end;
  gap: var(--space-2);
  min-width: 0;
}

textarea {
  flex: 1;
  min-width: 0;
  field-sizing: content;
  min-height: 36px;
  max-height: 7.5rem;
  resize: none;
  overflow-y: auto;
  padding: 7px 12px;
  border: var(--border-solid);
  border-radius: var(--radius-sm);
  outline: none;
  font: inherit;
  line-height: 1.35;
  color: var(--color-ink);
  background: var(--color-composer-bg, var(--color-surface));
  box-shadow: var(--shadow-hard-xs);
}

textarea:hover {
  background: var(--color-composer-hover-bg, var(--color-surface-elevated));
}

textarea:focus {
  background: var(--color-composer-bg, var(--color-surface));
  border-color: var(--color-focus, var(--color-border));
  box-shadow: var(--shadow-composer-focus, var(--shadow-hard-accent));
}

/* Narrow docks: keep placeholder clean on one line */
textarea::placeholder {
  color: var(--color-ink-subtle);
  max-height: 1.35em;
  overflow: hidden;
}

textarea:disabled {
  opacity: .55;
  cursor: not-allowed;
}

.send {
  color: var(--color-input-icon, var(--color-accent-ink));
  background: var(--color-send-bg, var(--color-accent));
}

.send:not(:disabled):hover {
  color: var(--color-input-icon, var(--color-accent-ink));
  background: var(--color-send-hover-bg, var(--color-accent-hover));
}

.send:disabled {
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
}
</style>
