<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { t } from '../../i18n'
import ConsentDialog, { type ConsentTopic } from '../../components/settings/ConsentDialog.vue'
import FormationRecovery from '../../components/settings/FormationRecovery.vue'
import ModuleToggle from '../../components/settings/ModuleToggle.vue'
import ObsidianMirror from '../../components/settings/ObsidianMirror.vue'
import SettingsDossier from '../../components/settings/SettingsDossier.vue'
import SettingsSelect from '../../components/settings/SettingsSelect.vue'
import { useSaveFlash } from '../../composables/use-save-flash'
import { useSettingsStore } from '../../stores/settings'
import { useStageStore } from '../../stores/stage'
import { formationFailure } from '../../../../stage-desktop/note-formation-errors.mjs'

const DASHSCOPE_HOST_RE = /^(?:dashscope(?:-intl|-us)?\.aliyuncs\.com|[\w-]+\.(?:cn-beijing|ap-southeast-1|us-east-1)\.maas\.aliyuncs\.com)$/
const MODEL_NAME_RE = /^[\w.-]{1,80}$/
const DEFAULT_EMBEDDING_MODEL = 'qwen3.7-text-embedding'

const settings = useSettingsStore()
const stage = useStageStore()
const { saved, flashSaved } = useSaveFlash()

const bridge = window.aislingDesktop?.noteReview
const mirror = window.aislingDesktop?.obsidianMirror
const observationBridge = window.aislingDesktop?.observationMemory

type Status = Awaited<ReturnType<NonNullable<typeof bridge>['list']>>
const state = ref<Status>()
const busy = ref(false)
const feedback = ref('')
const error = ref(false)
const visibleReviews = ref(2)

const observationDialog = ref<InstanceType<typeof ConsentDialog>>()
const observationBusy = ref(false)
const observationNote = ref('')
const observationStatus = ref<ObservationMemoryStatus>()
let observationRequest = 0
let request = 0
let checking = false

const memory = computed(() => settings.config.memory)

const initialEmbedding = () => ({
  provider: 'dashscope' as const,
  endpoint: settings.config.memory.embedding?.endpoint ?? '',
  credentialSource: settings.config.memory.embedding?.credentialSource ?? ('reuse' as const),
  apiKey: settings.config.memory.embedding?.apiKey ?? '',
  model: settings.config.memory.embedding?.model ?? DEFAULT_EMBEDDING_MODEL,
})

const embeddingDraft = reactive(initialEmbedding())
const embeddingError = ref('')
const embeddingBusy = ref(false)

watch(
  () => settings.config.memory.embedding,
  () => Object.assign(embeddingDraft, initialEmbedding()),
  { deep: true },
)

watch(
  () => [embeddingDraft.endpoint, embeddingDraft.credentialSource, embeddingDraft.apiKey, embeddingDraft.model],
  () => {
    if (embeddingError.value)
      embeddingError.value = ''
  },
)

const embeddingDirty = computed(() => {
  const base = initialEmbedding()
  return embeddingDraft.endpoint.trim() !== base.endpoint.trim()
    || embeddingDraft.credentialSource !== base.credentialSource
    || (embeddingDraft.credentialSource === 'dedicated' && embeddingDraft.apiKey.trim() !== base.apiKey.trim())
    || embeddingDraft.model.trim() !== base.model.trim()
})

function isValidDashScopeHttpsUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port
      && DASHSCOPE_HOST_RE.test(url.hostname)
  }
  catch {
    return false
  }
}

function hasReusableDashScopeSource(): boolean {
  const sources = [
    { url: settings.config.consciousness.baseUrl, apiKey: settings.config.consciousness.apiKey },
    { url: settings.config.vision.baseUrl, apiKey: settings.config.vision.apiKey },
    { url: settings.config.speech.endpoint, apiKey: settings.config.speech.apiKey },
  ]
  for (const source of sources) {
    if (!source.apiKey.trim())
      continue
    try {
      const parsed = new URL(source.url.trim())
      if (parsed.protocol === 'wss:')
        parsed.protocol = 'https:'
      if (parsed.protocol === 'https:' && DASHSCOPE_HOST_RE.test(parsed.hostname))
        return true
    }
    catch {
      // Ignore unparseable URLs from non-DashScope providers.
    }
  }
  return false
}

const reusableCredentialUnavailable = computed(() => {
  if (embeddingDraft.credentialSource !== 'reuse')
    return false
  if (hasReusableDashScopeSource())
    return false
  // Allow desktop env-based DASHSCOPE_API_KEY reuse when backend confirms embedding is ready.
  if (settings.config.memory.embedding?.credentialSource !== 'dedicated' && state.value?.embeddingConfigured === true)
    return false
  return true
})

async function saveEmbedding(): Promise<void> {
  if (embeddingBusy.value || !embeddingDirty.value)
    return
  embeddingError.value = ''
  const endpoint = embeddingDraft.endpoint.trim()
  const model = embeddingDraft.model.trim()
  const apiKey = embeddingDraft.apiKey.trim()
  if (endpoint && !isValidDashScopeHttpsUrl(endpoint)) {
    embeddingError.value = 'Check the endpoint.'
    return
  }
  if (!model || !MODEL_NAME_RE.test(model)) {
    embeddingError.value = 'Please enter a model.'
    return
  }
  if (embeddingDraft.credentialSource === 'dedicated' && !apiKey) {
    embeddingError.value = 'Please enter an API key.'
    return
  }
  embeddingBusy.value = true
  try {
    await settings.saveEmbedding({
      endpoint,
      model,
      credentialSource: embeddingDraft.credentialSource,
      ...(embeddingDraft.credentialSource === 'dedicated' ? { apiKey } : {}),
    })
    flashSaved()
    void refresh()
  }
  catch {
    embeddingError.value = 'Could not save settings.'
  }
  finally {
    embeddingBusy.value = false
  }
}

const observationRecipient = computed(() => {
  if (!settings.chatRecipient) return ''
  try {
    const [, endpoint, model] = JSON.parse(settings.chatRecipient) as [string, string, string]
    return `${new URL(endpoint).host} · ${model}`
  } catch { return '' }
})

const observationTopics = computed<ConsentTopic[]>(() => [
  {
    icon: '◈',
    title: 'What is remembered',
    description: t('Selected visible text from the active window and playing media metadata when observed or checked with Asryna.'),
  },
  {
    icon: '↗',
    title: 'Data recipient',
    description: observationRecipient.value
      ? `${t('Chat model')}: ${observationRecipient.value}`
      : t('Observations are sampled and selected on this device. Selected window text, images, playback details or short context may be sent as needed to TypeSafe / Jev or your configured Chat Provider.'),
  },
  {
    icon: '⌁',
    title: 'Retention and purpose',
    description: t('Raw screen and media observations are cached locally and compacted or cleared after up to 30 days. Formed long-term memory Notes stay in your local memory network until you turn off observation memory or delete them.'),
  },
  {
    icon: '⛨',
    title: 'You stay in control',
    description: t('Turning off Desktop Awareness stops new capture while keeping existing memories. Turning off observation memory at any time stops new collection and immediately deletes all local raw observations, compacted provenance records, observation Notes, links, vector index, and mirrored Obsidian files. External cloud sync or Git history copies are not controlled by Asryna local erasure.'),
  },
])

async function refresh() {
  if (!bridge || !settings.config.memory.enabled || checking) return
  const ticket = ++request
  checking = true
  try {
    const snapshot = await bridge.list()
    if (ticket === request) { state.value = snapshot; error.value = false }
  } catch {
    if (ticket === request) { state.value = undefined; error.value = true }
  } finally { checking = false }
}

async function refreshObservation() {
  if (!observationBridge || observationBusy.value) return
  const ticket = ++observationRequest
  try {
    const status = await observationBridge.status()
    if (ticket === observationRequest) observationStatus.value = status
  } catch {
    if (ticket === observationRequest) observationStatus.value = undefined
  }
}

async function toggleMemory(enabled: boolean) {
  observationNote.value = ''
  await settings.setMemoryEnabled(enabled)
  await refreshObservation()
}

async function saveObservation(enabled: boolean, closeDialog = false) {
  if (observationBusy.value) return
  observationBusy.value = true
  observationNote.value = ''
  ++observationRequest
  try {
    observationStatus.value = await settings.setObservationMemory(enabled)
    if (closeDialog) observationDialog.value?.close()
  } catch {
    observationNote.value = 'Could not save observation memory settings.'
  } finally {
    observationBusy.value = false
    await refreshObservation()
  }
}

async function toggleObservation(enabled: boolean) {
  if (observationBusy.value) return
  observationNote.value = ''
  if (!enabled) {
    await saveObservation(false)
    return
  }
  const status = observationStatus.value
  if (!status || !status.canAuthorize) {
    observationNote.value = status?.state === 'route-changed'
      ? 'The Chat route changed. Review the new route and authorize again.'
      : 'Enable Memory, Desktop Awareness and configure Chat first.'
    return
  }
  if (status.state === 'enabled') return
  observationDialog.value?.open()
}

async function decide(key: string, approved: boolean) {
  if (!bridge || busy.value) return
  busy.value = true
  feedback.value = ''
  try {
    const result = await bridge.decide(key, approved)
    feedback.value = result === 'applied' ? 'Memory saved.' : result === 'rejected'
      ? (approved ? 'The proposal could no longer be applied.' : 'Proposal rejected.')
      : result === 'outcome-unknown' ? 'Waiting to confirm the saved result.'
        : result === 'cancelled' || result === 'busy' ? '' : 'The proposal could no longer be applied.'
  } catch { feedback.value = 'The proposal could no longer be applied.' }
  finally { busy.value = false; await refresh() }
}

async function retry(id: string, attempt: number) {
  if (!bridge || busy.value) return
  busy.value = true
  feedback.value = ''
  try {
    const result = await bridge.retry(id, attempt)
    if (result === 'queued') stage.wakeFormation()
    feedback.value = result === 'queued' ? 'Memory will be processed again.'
      : result === 'completed' ? 'Saved result checked.' : 'Could not resume memory processing.'
  } catch (err) {
    feedback.value = formationFailure(err).code === 'formation-job-limit'
      ? 'Memory processing is unavailable; existing records were kept.' : 'Could not resume memory processing.'
  }
  finally { busy.value = false; await refresh() }
}

const observationStatusText = computed(() => observationNote.value
  || (observationStatus.value?.state === 'route-changed'
    ? 'The Chat route changed. Review the new route and authorize again.' : ''))

watch(
  () => [
    settings.config.memory.enabled,
    settings.config.desktopAwareness.enabled,
    settings.chatRecipient,
  ],
  refreshObservation,
  { immediate: true },
)

const proposals = computed(() => state.value?.items.slice(0, visibleReviews.value) ?? [])
watch(() => state.value?.pending, pending => { if (!pending) visibleReviews.value = 2 })
watch(() => memory.value.enabled, enabled => {
  if (enabled) void refresh()
  else { request++; state.value = undefined; error.value = false; feedback.value = ''; visibleReviews.value = 2 }
})

let timer: ReturnType<typeof setInterval> | undefined
function onVisibilityChange() {
  if (!document.hidden && !busy.value) void refresh()
}
onMounted(() => {
  if (!bridge) return
  void refresh()
  document.addEventListener('visibilitychange', onVisibilityChange)
  timer = setInterval(() => { if (!document.hidden && !busy.value) void refresh() }, 3000)
})
onUnmounted(() => {
  request++
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

const actions: Record<string, string> = {
  ADD: 'Add memory', UPDATE: 'Revise memory', NOOP: 'Add evidence', SUPERSEDE: 'Replace memory', RETRACT: 'Retract memory',
}
const kinds: Record<string, string> = {
  event: 'Event', fact: 'Fact', pattern: 'Pattern', preference: 'Preference',
  'project-state': 'Project state', 'open-question': 'Open question',
}
const bases: Record<string, string> = { direct: 'Direct evidence', inferred: 'Inference', mixed: 'Mixed evidence' }
</script>

<template>
  <SettingsDossier code="05" title="Memory" class="memory-page">
    <ModuleToggle label="Enable memory" :enabled="memory.enabled" @change="toggleMemory" />

    <form class="form" @submit.prevent="saveEmbedding">
      <div class="field">
        <span class="label">{{ t('Provider') }}</span>
        <SettingsSelect
          :model-value="embeddingDraft.provider"
          :label="t('Provider')"
          :options="[{ value: 'dashscope', label: 'DashScope (Native API)' }]"
        />
      </div>

      <label class="field">
        <span class="label">{{ t('API Endpoint') }}</span>
        <input v-model="embeddingDraft.endpoint" type="url" placeholder="https://dashscope.aliyuncs.com" />
      </label>

      <div class="field">
        <span class="label">{{ t('Credential source') }}</span>
        <SettingsSelect
          v-model="embeddingDraft.credentialSource"
          :label="t('Credential source')"
          :options="[
            { value: 'reuse', label: t('Reuse existing DashScope') },
            { value: 'dedicated', label: t('Dedicated DashScope key') },
          ]"
        />
      </div>

      <label v-if="embeddingDraft.credentialSource === 'dedicated'" class="field">
        <span class="label">{{ t('API Key') }}</span>
        <input v-model="embeddingDraft.apiKey" type="password" placeholder="sk-…" autocomplete="off" />
      </label>

      <p v-if="reusableCredentialUnavailable" class="field-hint" role="status">
        {{ t('No reusable DashScope API key found in Consciousness, Vision, or Speech. Configure a DashScope service or switch to a dedicated key.') }}
      </p>

      <label class="field">
        <span class="label">{{ t('Model') }}</span>
        <input v-model="embeddingDraft.model" type="text" :placeholder="DEFAULT_EMBEDDING_MODEL" />
      </label>

      <ModuleToggle
        v-if="observationBridge"
        label="Observation memory"
        :enabled="observationStatus?.state === 'enabled'"
        :disabled="observationBusy || !memory.enabled"
        :status="observationStatusText"
        @change="toggleObservation"
      />

      <ObsidianMirror v-if="mirror" />

      <div class="actions">
        <p v-if="saved" class="status saved">{{ t('Saved.') }}</p>
        <p v-else-if="embeddingError" class="status error" role="status">{{ t(embeddingError) }}</p>
        <button type="submit" class="btn primary" :disabled="embeddingBusy || !embeddingDirty">{{ t('Save') }}</button>
      </div>
    </form>

    <p v-if="mirror && memory.obsidianMirror?.enabled" class="memory-state mirror-scope">
      {{ t('Read-only local mirror of authorized memories (excluding raw screen logs). External cloud sync or Git history copies are not controlled by Asryna local erasure.') }}
    </p>
    <p v-if="memory.enabled && bridge && (error || state?.unavailable)" class="memory-state" role="status">
      {{ t('Memory is temporarily unavailable.') }}
    </p>
    <p v-if="memory.enabled && bridge && feedback" class="memory-state" role="status">
      {{ t(feedback) }}
    </p>
    <FormationRecovery v-if="memory.enabled && bridge && state?.formation" :state="state.formation" :busy="busy" @retry="retry" />

    <template v-if="memory.enabled && bridge && state?.pending">
      <section class="review" aria-labelledby="review-title">
        <h3 id="review-title" class="module-section-title">{{ t('Review proposals') }}<span> ({{ state.pending }})</span></h3>
        <article v-for="item in proposals" :key="item.key" :data-review-key="item.key">
          <div class="review-summary">
            <div class="review-description">
              <h4>{{ t(actions[item.action] ?? 'Memory') }}</h4>
              <p class="review-preview">{{ item.content }}</p>
            </div>
            <div class="review-actions">
              <button type="button" class="btn" :disabled="busy" @click="decide(item.key, false)">{{ t('Reject') }}</button>
              <button v-if="item.approvable" type="button" class="btn primary" :disabled="busy" @click="decide(item.key, true)">{{ t('Approve') }}</button>
            </div>
          </div>
          <details class="review-evidence">
            <summary>{{ t('Original evidence') }}</summary>
            <p>{{ item.content }}</p>
            <p class="memory-state">{{ t(kinds[item.kind] ?? 'Memory') }} · {{ t(bases[item.basis] ?? 'Direct evidence') }}</p>
            <p v-if="item.uncertainty"><strong>{{ t('Uncertainty') }}</strong> {{ item.uncertainty }}</p>
            <p v-if="item.target"><strong>{{ t('Existing memory') }}</strong> {{ item.target }}</p>
            <blockquote v-for="(quote, i) in item.quotes" :key="i">{{ quote }}</blockquote>
          </details>
          <p v-if="!item.approvable" class="memory-state">{{ t('This proposal cannot be approved because its identity or evidence could not be verified.') }}</p>
        </article>
        <button v-if="proposals.length < state.items.length" type="button" class="btn review-more"
          @click="visibleReviews += 2">{{ t('Show more proposals') }}</button>
      </section>
    </template>

    <ConsentDialog
      ref="observationDialog"
      id="observation-memory-agreement"
      title="Let Asryna remember shared desktop observations"
      subtitle="Observation memory lets Asryna turn selected screen and media observations into long-term memories so she can recall them in later conversations."
      :topics="observationTopics"
      checkbox-label="I’ve read and agree to the observation memory description."
      :busy="observationBusy"
      :status="observationNote"
      @confirm="saveObservation(true, true)"
    />
  </SettingsDossier>
</template>

<style scoped>
.memory-page { max-width: var(--settings-max-width); }
.memory-state { margin-top: var(--space-3); color: var(--color-ink-muted); font-size: .84rem; line-height: 1.45; }
.review { margin-top: var(--space-6); }
.review article { margin: .75rem 0; padding: var(--space-3) var(--space-4); border: var(--border-solid); border-radius: var(--radius-sm); background: var(--color-surface); box-shadow: var(--shadow-hard-sm); overflow-wrap: anywhere; }
.review h4 { margin: 0; font: inherit; color: var(--color-ink-muted); font-size: .85rem; font-weight: 700; }
.review p { margin: .45rem 0; }
.review-summary { display: flex; align-items: center; gap: var(--space-4); }
.review-description { flex: 1; min-width: 0; }
.review-preview { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.review-evidence { color: var(--color-ink-muted); font-size: .85rem; }
.review-evidence[open] { color: var(--color-ink); }
.review-evidence p, .review blockquote { white-space: pre-wrap; }
.review summary { cursor: pointer; }
.review blockquote { margin: .5rem 0; padding-inline-start: .75rem; border-inline-start: 2px solid var(--color-border); white-space: pre-wrap; }
.review-actions { display: flex; flex-wrap: wrap; justify-content: end; gap: var(--space-2); }
.review-actions .btn { min-height: 38px; }
@media (max-width: 600px) { .review-summary { flex-wrap: wrap; } .review-actions { margin-left: auto; } }
</style>
