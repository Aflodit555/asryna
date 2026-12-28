<script setup lang="ts">
import { t } from '../i18n'
import { ref } from 'vue'

import { readImageFile, validateImageFile, type SelectedImage } from '../image/file'
import Icon from './Icon.vue'

defineProps<{ image: SelectedImage | undefined }>()

const emit = defineEmits<{
  (event: 'select', image: SelectedImage): void
  (event: 'remove'): void
}>()

const input = ref<HTMLInputElement>()
const error = ref('')

function pick(): void {
  input.value?.click()
}

async function onChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file)
    return

  const invalid = validateImageFile(file)
  if (invalid) {
    error.value = invalid
    return
  }
  error.value = ''
  emit('select', await readImageFile(file))
}
</script>

<template>
  <div class="image-input">
    <input ref="input" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onChange" />
    <div v-if="image" class="preview">
      <img :src="image.previewUrl" :alt="t('attachment')" />
      <button type="button" class="remove" :title="t('Remove image')" :aria-label="t('Remove image')" @click="emit('remove')">
        <Icon name="close" :size="12" />
      </button>
    </div>

    <p v-if="error" class="error">{{ t(error) }}</p>

    <button type="button" class="icon-btn" :title="t('Attach an image')" :aria-label="t('Attach an image')" @click="pick">
      <Icon name="image" />
    </button>
  </div>
</template>

<style scoped>
/* Column that grows upward from the button: the row keeps its bottom line and the message list gives up the height.
   Width stays one button wide; the preview and error overflow into the empty space above the other buttons. */
.image-input { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); flex: none; width: 36px }
.preview { position: relative; width: max-content; animation: pop-in var(--motion-fast) var(--ease-snap) }
.preview img { display: block; max-width: 160px; max-height: 120px; border: var(--border-solid); border-radius: var(--radius-sm); box-shadow: var(--shadow-hard-xs) }
.remove { position: absolute; top: -8px; right: -8px; width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; padding: 0; border: var(--border-solid); border-radius: var(--radius-xs); background: var(--color-surface); color: var(--color-ink); box-shadow: var(--shadow-hard-xs); transition: transform var(--motion-snap) var(--ease-snap) }
.remove:hover { background: var(--color-danger-soft); color: var(--color-danger) }
.remove:active { transform: translate(1px, 1px); box-shadow: var(--shadow-hard-none) }
.error { width: max-content; max-width: 20rem; font-size: .75rem; color: var(--color-danger) }
</style>
