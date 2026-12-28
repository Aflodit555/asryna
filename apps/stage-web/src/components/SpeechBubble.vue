<script setup lang="ts">
import { t } from '../i18n'
import { computed, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{
  text: string
  pending: boolean
  searching: boolean
  speaking: boolean
}>()

const visible = ref(false)
const content = computed(() => props.searching ? 'searching' : props.text ? 'line' : props.pending ? 'thinking' : 'hidden')
let timer: ReturnType<typeof setTimeout> | undefined
let thinkingTimer: ReturnType<typeof setTimeout> | undefined
const thinkingCycle = ref(0)

watch(content, kind => {
  clearTimeout(thinkingTimer)
  if (kind !== 'thinking') return
  const replay = () => {
    if (content.value !== 'thinking') return
    thinkingCycle.value++
    thinkingTimer = setTimeout(replay, 1500)
  }
  thinkingTimer = setTimeout(replay, 1500)
}, { immediate: true })

watch([content, () => props.text], () => {
  visible.value = content.value !== 'hidden'
}, { immediate: true })

watch([content, () => props.text, () => props.pending, () => props.speaking],
  ([kind, text, pending, speaking], previous) => {
    clearTimeout(timer)
    // Streaming and voice generation also hold the line until they finish.
    if (kind !== 'line' || pending || speaking) return
    const delay = previous[3] ? 1500 : 2000 + text.length * 150
    timer = setTimeout(() => { visible.value = false }, delay)
  }, { immediate: true })

onUnmounted(() => {
  clearTimeout(timer)
  clearTimeout(thinkingTimer)
})
</script>

<template>
  <div
    data-desktop-hit
    class="speech-bubble"
    :class="{ 'is-thinking': content === 'thinking' }"
    :hidden="!visible"
    role="status"
    aria-live="polite"
    :aria-label="content === 'thinking' ? t('Thinking') : undefined"
  >
    <span v-if="content === 'line' || content === 'searching'" class="bubble-tag" aria-hidden="true">ASRYNA</span>
    <div class="bubble-body">
      <p v-if="content === 'searching'" class="doing">
        <svg class="search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
        </svg>
        <span>{{ t('Searching…') }}</span>
      </p>
      <span v-else-if="content === 'line'" class="line">{{ text }}</span>
      <span v-else-if="content === 'thinking'" :key="thinkingCycle" class="dots" aria-hidden="true">
        <span v-for="dot in 3" :key="dot" class="dots__dot"><span class="dots__dot-inner" /></span>
      </span>
    </div>
    <svg class="bubble-tail" width="24" height="19" viewBox="0 0 24 19" aria-hidden="true">
      <path d="M 1.5 0 L 13.5 0 Q 13 9.5 19.5 17.5 Q 6.5 10 1.5 0 Z" class="tail-fill" />
      <path d="M 2 1 Q 6.5 10 19.5 17.5 Q 13 9.5 13 1" class="tail-stroke" />
    </svg>
  </div>
</template>

<style scoped>
.speech-bubble {
  position: absolute;
  left: 50%;
  bottom: 0;
  transform: translateX(-50%);
  width: max-content;
  max-width: min(320px, calc(100% - 24px));
  height: fit-content;
  padding-top: 9px;
  padding-bottom: 16px;
  font-size: 14px;
  line-height: 1.55;
  color: var(--color-ink);
  filter: var(--shadow-drop-soft);
  transition: opacity .1s var(--ease-snap), display .1s allow-discrete;
  @starting-style { opacity: 0; }
}
.speech-bubble.is-thinking {
  padding-top: 0;
}
.speech-bubble[hidden] { display: none !important; opacity: 0; }

/* Overlap label riding the top-left border without taking up interior height */
.bubble-tag {
  position: absolute;
  top: 0;
  left: 16px;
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

.bubble-body {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  max-width: 100%;
  padding: 12px 16px;
  border: var(--border-hairline);
  border-radius: 12px;
  background: var(--color-surface);
  max-height: var(--bubble-max-height, 240px);
  overflow-x: hidden;
  overflow-y: auto;
}

/* Localized halftone dots: tightly constrained to bottom-right ~20-25% corner wedge */
.speech-bubble:not(.is-thinking) .bubble-body::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  width: min(104px, 40%);
  height: min(72px, 58%);
  border-bottom-right-radius: inherit;
  pointer-events: none;
  background-image: radial-gradient(circle, var(--color-halftone-bubble) 1.3px, transparent 1.35px);
  background-size: 5.5px 5.5px;
  background-position: right bottom;
  -webkit-mask-image: radial-gradient(circle at 100% 100%, #000 0%, rgb(0 0 0 / 0.65) 26%, transparent 64%);
  mask-image: radial-gradient(circle at 100% 100%, #000 0%, rgb(0 0 0 / 0.65) 26%, transparent 64%);
}

.bubble-tail {
  position: absolute;
  left: 50%;
  bottom: 0;
  transform: translateX(-35%);
  display: block;
  pointer-events: none;
}
.tail-fill {
  fill: var(--color-surface);
}
.tail-stroke {
  fill: none;
  stroke: var(--color-border);
  stroke-width: 1;
  stroke-linejoin: miter;
  stroke-linecap: round;
}

/* Thinking bubble: same surface/border/tail, compact original size, no extra decoration */
.speech-bubble.is-thinking .bubble-body {
  display: grid;
  place-items: center;
  width: 4.5em;
  height: calc(1lh + 16px);
  padding: 0;
  overflow: hidden;
}

.dots { position: absolute; inset: 0; display: grid; grid-template-columns: repeat(3, auto); justify-content: center; align-content: center; gap: 4px; }
.dots__dot { --size: 4px; position: relative; width: var(--size); height: var(--size); }
.dots__dot:nth-child(1) { --delay: 0s; --y: -150%; --x: calc(var(--size) * 2); }
.dots__dot:nth-child(2) { --delay: .15s; --y: -250%; --x: calc(var(--size) * 2); }
.dots__dot:nth-child(3) { --delay: .3s; --y: -300%; --x: calc(var(--size) * -4); }
.dots__dot-inner { position: absolute; top: 0; left: 0; width: 100%; height: 100%; transform-origin: center bottom; animation: scale1 .6s ease-in-out calc(0s + var(--delay, 0s)) both; }
.dots__dot-inner::after { content: ""; display: block; position: absolute; top: 0; left: 0; width: 100%; height: 100%; border-radius: 50%; background-color: var(--color-ink-muted); transform-origin: center bottom; animation: jump .6s ease-in-out calc(.2s + var(--delay, 0s)) both, scale2 .2s ease-out calc(.8s + var(--delay, 0s)) forwards; }

.line, .doing {
  position: relative;
  z-index: 1;
  max-width: 100%;
}
.line {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: normal;
}
.doing {
  display: flex;
  align-items: center;
  gap: .5em;
  color: var(--color-ink-muted);
  font-weight: 600;
}
.doing > span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.search-icon { flex: none; animation: look 1.6s ease-in-out infinite; }

@keyframes look { 25% { translate: 2px -1px; } 50% { translate: 0 -2px; } 75% { translate: -2px -1px; } }
@keyframes scale1 {
  from { transform: scale(1, 1); }
  20% { transform: scale(1.2, 0.7); }
  60% { transform: scale(0.8, 1.2); }
  to { transform: scale(1, 1); }
}
@keyframes scale2 {
  from, to { transform: scale(1, 1); }
  50% { transform: scale(1.2, 0.7); }
}
@keyframes jump {
  from { left: 0; }
  to { left: var(--x); }
  from, to { transform: translateY(0); }
  50% { transform: translateY(var(--y)); }
}
@media (prefers-reduced-motion: reduce) {
  .speech-bubble { transition-duration: 1ms; }
  .dots__dot-inner, .dots__dot-inner::after, .search-icon { animation: none; }
}
</style>
