<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

const props = defineProps<{
  modelValue: string
  options: { value: string, label: string }[]
  label: string
  placeholder?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const picker = ref<HTMLDetailsElement>()
const selected = computed(() => props.options.find(option => option.value === props.modelValue)?.label ?? props.placeholder ?? '')

function choose(value: string): void {
  emit('update:modelValue', value)
  if (picker.value) picker.value.open = false
}

function closeOutside(event: PointerEvent): void {
  if (picker.value && !picker.value.contains(event.target as Node))
    picker.value.open = false
}

onMounted(() => document.addEventListener('pointerdown', closeOutside))
onUnmounted(() => document.removeEventListener('pointerdown', closeOutside))
</script>

<template>
  <details ref="picker" class="settings-picker" @keydown.esc="picker && (picker.open = false)">
    <summary :aria-label="`${label}: ${selected}`" :title="selected"><span>{{ selected }}</span></summary>
    <div class="pop options">
      <button v-for="option in options" :key="option.value" type="button" :aria-current="modelValue === option.value ? 'true' : undefined" @click="choose(option.value)">{{ option.label }}</button>
    </div>
  </details>
</template>

<style scoped>
.settings-picker {
  position: relative;
  min-width: 0;
  width: 100%;
  color: var(--color-ink);
}
.settings-picker summary > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.settings-picker summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--color-border-soft);
  border-radius: var(--radius-xs);
  background: var(--color-field);
  color: var(--color-ink);
  font-size: .88rem;
  font-weight: 600;
  cursor: pointer;
  list-style: none;
  white-space: nowrap;
}
.settings-picker summary::-webkit-details-marker { display: none }
.settings-picker summary::after {
  content: '';
  width: 6px;
  height: 6px;
  flex: none;
  border-right: 1.5px solid var(--color-border);
  border-bottom: 1.5px solid var(--color-border);
  transform: translateY(-2px) rotate(45deg);
}
.settings-picker[open] summary::after {
  transform: translateY(2px) rotate(-135deg);
}
.settings-picker summary:hover,
.settings-picker[open] summary {
  border-color: var(--color-border);
  background: var(--color-field-hover);
}
.settings-picker .options {
  position: absolute;
  z-index: 20;
  top: calc(100% + 6px);
  right: 0;
  min-width: 100%;
  max-height: 240px;
  overflow-y: auto;
  padding: var(--space-1);
}
.settings-picker .options button {
  display: block;
  width: 100%;
  padding: 7px 10px;
  border: var(--border-w) solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-ink);
  font: inherit;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.settings-picker .options button:hover,
.settings-picker .options button:focus-visible {
  background: var(--color-surface-hover);
  border-color: var(--color-border);
}
.settings-picker .options button[aria-current="true"] {
  background: var(--color-accent-soft);
  color: var(--color-accent-soft-ink, var(--color-accent-ink));
  border-color: var(--color-border);
  font-weight: 700;
}
</style>
