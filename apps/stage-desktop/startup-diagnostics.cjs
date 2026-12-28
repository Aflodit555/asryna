const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { windowsRuntimeBase } = require('./desktop-profile.cjs')

const workerErrors = [
  'stale-worker-resources', 'worker-resources-locked', 'unexpected-runtime', 'spawn-failed',
  'canonical-worker-resources-required', 'startup-exit', 'worker-exit', 'worker-unavailable',
  'worker-stopped', 'pipe-error', 'protocol-version', 'unexpected-schema', 'invalid-response',
  'unexpected-response', 'ERR_DLOPEN_FAILED', 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND',
]
const knownCodes = new Set([
  ...workerErrors, 'startup-error', 'database-error', 'startup-timeout', 'request-timeout',
  'shutdown-timeout', 'outcome-unknown', 'worker-closing', 'queue-full', 'ENOENT', 'EPERM',
  'EACCES', 'EBUSY', 'ENOSPC', 'EIO', 'EEXIST', 'ERR_ASSERTION', 'invalid-formation-jobs',
  'invalid-embedding-jobs', 'erase-journal-invalid', 'erasure-pending', 'erasure-work-limit',
  'erase-journal-conflict', 'formation-job-limit', 'invalid-initialized-memory-profile',
  'invalid-unified-memory-profile', 'corrupt-memory-profile', 'profile-initialization-failed',
  'memory-maintenance-active', 'retired-memory-profile', 'dual-memory-profiles-detected',
  'legacy-memory-profile-cannot-use-v2', 'note-v2-profile-requires-explicit-mode',
  'unmarked-memory-state-requires-migration', 'unknown-memory-authority', 'migration-not-committed',
  'invalid-migration-state', 'migration-archive-required', 'unsafe-migration-path',
  'unified-memory-profile-not-prepared', 'unified-erasure-journals-require-reconciliation',
])
const categories = new Set([
  'memory-worker-unavailable', 'memory-database-locked', 'memory-database-schema',
  'memory-startup-timeout', 'memory-recovery-failed', 'profile-initialization-failed',
])
const phases = new Set(['profile', 'worker-runtime', 'database-open', 'recovery', 'profile-commit'])
const events = new Set([
  'startup', 'profile-check', 'profile-checked', 'recovery-start', 'worker-start', 'worker-ready',
  'worker-exit', 'recovery-complete', 'startup-failed', 'close-complete', 'close-failed',
])

function memoryStartupError(error, phase, initializing, missingWorker) {
  const code = error?.code
  const causeCode = error?.causeCode
  const startup = code === 'startup-error'
  let category = initializing ? 'profile-initialization-failed' : 'memory-recovery-failed'
  if (startup && error.phase === 'database-open' && error.reason === 'database-locked') category = 'memory-database-locked'
  else if (startup && error.phase === 'database-open' && error.reason === 'database-schema') category = 'memory-database-schema'
  else if (code === 'startup-timeout' || code === 'request-timeout' || causeCode === 'request-timeout')
    category = 'memory-startup-timeout'
  else if (workerErrors.includes(code) || workerErrors.includes(causeCode) || missingWorker
    || (startup && error.phase === 'worker-runtime') || error?.message === 'canonical-worker-resources-required')
    category = 'memory-worker-unavailable'
  return Object.assign(new Error(category, { cause: error }), {
    code, causeCode, phase: startup && phases.has(error.phase) ? error.phase : phase,
  })
}

const filePattern = /^memory-startup-\d{13}-[0-9a-f-]{36}\.jsonl$/
const maxFiles = 5
const maxBytes = 16 * 1024

// The normal logging path is assigned only after Profile validation.
function createStartupDiagnostics(app) {
  const started = Date.now()
  const startTick = performance.now()
  const id = randomUUID()
  let file
  let bytes = 0
  function record(event, detail = {}) {
    if (!file || !events.has(event)) return
    try {
      const row = { id, event, elapsedMs: Math.round(performance.now() - startTick) }
      if (event === 'startup') {
        row.startedAt = new Date(started).toISOString()
        const version = app.getVersion()
        if (/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)) row.version = version
      }
      if (['initializing', 'initialized', 'unified', 'existing-note-v2'].includes(detail.status))
        row.status = detail.status
      if (phases.has(detail.phase)) row.phase = detail.phase
      if (categories.has(detail.category)) row.category = detail.category
      if (knownCodes.has(detail.code)) row.code = detail.code
      if (knownCodes.has(detail.causeCode)) row.causeCode = detail.causeCode
      if (event === 'worker-exit' && Number.isInteger(detail.code)) row.exitCode = detail.code
      if (event === 'worker-exit' && ['SIGKILL', 'SIGTERM'].includes(detail.signal)) row.signal = detail.signal
      if (event === 'worker-ready' && Number.isFinite(detail.startupMs)) row.startupMs = Math.round(detail.startupMs)
      const line = JSON.stringify(row) + '\n'
      if (bytes + Buffer.byteLength(line) > maxBytes) return
      fs.appendFileSync(file, line, { flag: bytes ? 'a' : 'wx' })
      bytes += Buffer.byteLength(line)
    } catch { file = undefined }
  }
  if (app.isPackaged && process.platform === 'win32') {
    try {
      const dir = path.join(windowsRuntimeBase(app.getPath('home'), process.env), 'Logs')
      fs.mkdirSync(dir, { recursive: true })
      file = path.join(dir, `memory-startup-${started}-${id}.jsonl`)
      record('startup')
      if (file) {
        const old = fs.readdirSync(dir, { withFileTypes: true })
          .filter(entry => entry.isFile() && filePattern.test(entry.name) && entry.name !== path.basename(file))
          .map(entry => entry.name).sort().reverse()
        for (const name of old.slice(maxFiles - 1)) fs.unlinkSync(path.join(dir, name))
      }
    } catch { /* Logging is best effort, including retention. */ }
  }
  return record
}

module.exports = { createStartupDiagnostics, memoryStartupError }
