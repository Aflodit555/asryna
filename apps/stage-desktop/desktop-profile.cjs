const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { durable } = require('./memory-files.cjs')
const { exists, authority, databasePath, legacyFiles, unmarkedFiles, readMigration } = require('./memory-authority.cjs')
const { UNIFIED_PROFILE_FILE } = require('./memory-database/protocol.cjs')
const { uuid } = require('./memory-database/note-v1.cjs')

const initReceiptFile = 'memory-profile-init.v1.json'
const retiredFile = 'memory-profile-retired.v1.json'
const archiveName = 'legacy-profile-archive'
const maintenanceFile = 'memory-maintenance.v1.json'
const LEGACY_PROFILE_SEGMENTS = ['@aisling', 'stage-desktop-note-v2']
const FORMAL_PROFILE_NAME = 'Asryna'
const DEV_PROFILE_DIRNAME = 'asryna-dev-profile'
const DEV_CACHE_DIRNAME = 'asryna-dev-cache'

const lockEntries = ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']
const LOCK_ENTRY_SET = new Set(lockEntries)
const ALLOWED_INITIALIZING_ENTRIES = new Set([
  initReceiptFile,
  `${initReceiptFile}.tmp`,
  'memory-authority',
  'memory-authority.tmp',
  'aisling-store.json',
  'aisling-store.json.tmp',
  'note-formation-jobs.v1.json',
  'note-formation-jobs.v1.json.tmp',
  'memory-erasure.v1.json',
  'memory-erasure.v1.json.tmp',
  'memory-note-v2',
])

const check = (value, code = 'invalid-unified-memory-profile') => {
  if (!value) throw new Error(code)
}

const readJson = (file, code = 'invalid-unified-memory-profile') => {
  try {
    check(exists(file), code)
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    throw new Error(code)
  }
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Canonical default platform configuration matching `@aisling/core` `createDefaultPlatformConfig()`.
 * Never auto-enables Desktop Awareness, Observation Memory, or background LLM Note Formation.
 */
function defaultInitialDesktopConfig() {
  return {
    consciousness: {
      providerType: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: '',
      temperature: 1,
    },
    desktopAwareness: {
      enabled: false,
      cooldownSeconds: 30,
      jevApiKey: '',
    },
    speech: {
      enabled: false,
      providerType: 'none',
      apiKey: '',
      model: 'qwen-audio-3.0-tts-flash',
      voice: 'longanhuan_v3.6',
      transport: 'websocket',
      endpoint: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    },
    vision: {
      enabled: false,
      providerType: 'none',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
    },
    webSearch: {
      enabled: true,
      providerType: 'duckduckgo',
    },
    memory: {
      enabled: false,
    },
  }
}

function defaultInitialDesktopStoreData() {
  return {
    'aisling.conversations.v1': JSON.stringify({ sessions: [] }),
    'aisling.config.v1': JSON.stringify(defaultInitialDesktopConfig()),
  }
}

function defaultInitialFormationJobs() {
  return { version: 1, progress: {}, batches: [] }
}

function safeGetPath(app, name) {
  try {
    const value = app?.getPath?.(name)
    return typeof value === 'string' && value ? value : undefined
  } catch {
    return undefined
  }
}

function safeSetPath(app, name, value) {
  if (!value || typeof app?.setPath !== 'function') return
  try {
    app.setPath(name, value)
  } catch {
    // Minimal synthetic unit-test `app` stubs may only accept `userData` / `sessionData`.
  }
}

function isPathInside(parent, target) {
  const normParent = process.platform === 'win32' ? path.resolve(parent).toLowerCase() : path.resolve(parent)
  const normTarget = process.platform === 'win32' ? path.resolve(target).toLowerCase() : path.resolve(target)
  const rel = path.relative(normParent, normTarget)
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Ensures `targetPath` is absolute and contains no symlink/junction segments along
 * any existing prefix, and if `targetPath` exists, it is an ordinary directory.
 * @param {string} targetPath
 * @param {string} [errorCode]
 */
function assertCanonicalTargetDirectory(targetPath, errorCode = 'canonical-memory-profile-required') {
  check(typeof targetPath === 'string' && path.isAbsolute(targetPath), errorCode)
  const normalized = path.normalize(targetPath)
  const pending = []
  let probe = normalized
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe)
    check(parent !== probe, errorCode)
    pending.unshift(path.basename(probe))
    probe = parent
  }
  const stat = fs.lstatSync(probe)
  check(!stat.isSymbolicLink() && stat.isDirectory(), errorCode)
  const realProbe = fs.realpathSync(probe)
  const sameRoot = process.platform === 'win32'
    ? realProbe.toLowerCase() === probe.toLowerCase()
    : realProbe === probe
  check(sameRoot, errorCode)
  return pending.length ? path.join(realProbe, ...pending) : realProbe
}

/**
 * Checks whether a direct child entry of `profileDir` is a known Chromium/Electron
 * single-instance lock artifact (never a directory). Lock files are never deleted
 * or modified during profile inspection.
 *
 * @param {string} profileDir
 * @param {string} entryName
 */
function isKnownLockEntry(profileDir, entryName) {
  if (!LOCK_ENTRY_SET.has(entryName)) return false
  const info = fs.lstatSync(path.join(profileDir, entryName), { throwIfNoEntry: false })
  return Boolean(info && !info.isDirectory())
}

/**
 * Lists meaningful entries in a target profile directory, excluding known
 * non-directory Chromium/Electron single-instance lock artifacts.
 *
 * @param {string} directory
 * @param {string} [errorCode]
 */
function readProfileContentEntries(directory, errorCode = 'corrupt-memory-profile') {
  const canonical = assertCanonicalTargetDirectory(directory, errorCode)
  if (!fs.existsSync(canonical)) return []
  return fs.readdirSync(canonical).filter(name => !isKnownLockEntry(canonical, name))
}

function validateStoreDataObject(data, code) {
  check(data && typeof data === 'object' && !Array.isArray(data), code)
  if (data['aisling.conversations.v1'] !== undefined) {
    check(typeof data['aisling.conversations.v1'] === 'string', code)
    const parsed = JSON.parse(data['aisling.conversations.v1'])
    check(Array.isArray(parsed?.sessions), code)
  }
  if (data['aisling.config.v1'] !== undefined) {
    check(typeof data['aisling.config.v1'] === 'string', code)
    const parsed = JSON.parse(data['aisling.config.v1'])
    check(parsed && typeof parsed === 'object' && !Array.isArray(parsed), code)
    if (parsed.memory !== undefined) {
      check(parsed.memory && typeof parsed.memory === 'object' && !Array.isArray(parsed.memory), code)
    }
  }
}

function validateFormationJobsObject(jobs, code) {
  check(jobs && typeof jobs === 'object' && jobs.version === 1
    && jobs.progress && typeof jobs.progress === 'object' && Array.isArray(jobs.batches), code)
}

function readUnifiedProfile(profile) {
  const file = path.join(profile, UNIFIED_PROFILE_FILE)
  if (!exists(file)) return undefined
  const state = readJson(file, 'invalid-unified-memory-profile')
  check(state.version === 1 && uuid(state.id) && state.phase === 'committed'
    && /^[a-f0-9]{64}$/.test(state.manifest) && state.archive === archiveName)
  check(exists(path.join(profile, archiveName)) && fs.statSync(path.join(profile, archiveName)).isDirectory())
  check(fs.realpathSync(path.join(profile, archiveName)) === path.join(profile, archiveName))
  // The archive is a privacy/recovery artifact, never a runtime memory input.
  check(exists(path.join(profile, archiveName, 'aisling-reflections.v1.json')))
  check(Array.isArray(JSON.parse(readJson(path.join(profile, archiveName, 'aisling-store.json'))['aisling.conversations.v1']).sessions))
  check(exists(path.join(profile, 'memory-authority')) && fs.readFileSync(path.join(profile, 'memory-authority'), 'utf8') === authority)
  check(!exists(path.join(profile, 'memory-migration.v1.json')))
  check(exists(databasePath(profile)) && fs.statSync(databasePath(profile)).size > 0)
  check(exists(path.join(profile, 'aisling-store.json')) && exists(path.join(profile, 'note-formation-jobs.v1.json')))
  const data = readJson(path.join(profile, 'aisling-store.json'))
  check(Array.isArray(JSON.parse(data['aisling.conversations.v1']).sessions))
  check(typeof JSON.parse(data['aisling.config.v1']).memory === 'object')
  return state
}

function readInitializedProfile(profile) {
  const file = path.join(profile, initReceiptFile)
  if (!exists(file)) return undefined
  const code = 'invalid-initialized-memory-profile'
  const state = readJson(file, code)
  check(state && state.version === 1 && uuid(state.id)
    && Number.isSafeInteger(state.startedAt) && state.startedAt > 0
    && (state.phase === 'initializing' || state.phase === 'committed'), code)
  check(!exists(path.join(profile, UNIFIED_PROFILE_FILE))
    && !exists(path.join(profile, archiveName))
    && !exists(path.join(profile, 'memory-migration.v1.json'))
    && !exists(path.join(profile, 'memory-erasure.v2.json'))
    && !legacyFiles.some(name => exists(path.join(profile, name))), code)

  if (state.phase === 'committed') {
    check(Number.isSafeInteger(state.committedAt) && state.committedAt >= state.startedAt, code)
    check(exists(path.join(profile, 'memory-authority'))
      && fs.readFileSync(path.join(profile, 'memory-authority'), 'utf8') === authority, code)
    check(exists(databasePath(profile)) && fs.statSync(databasePath(profile)).size > 0, code)
    check(exists(path.join(profile, 'aisling-store.json'))
      && exists(path.join(profile, 'note-formation-jobs.v1.json')), code)
    const data = readJson(path.join(profile, 'aisling-store.json'), code)
    try { validateStoreDataObject(data, code) } catch { throw new Error(code) }
    const jobs = readJson(path.join(profile, 'note-formation-jobs.v1.json'), code)
    validateFormationJobsObject(jobs, code)
    return state
  }

  for (const name of readProfileContentEntries(profile, code)) {
    check(ALLOWED_INITIALIZING_ENTRIES.has(name), code)
  }
  if (exists(path.join(profile, 'memory-authority'))) {
    check(fs.readFileSync(path.join(profile, 'memory-authority'), 'utf8') === authority, code)
  }
  if (exists(path.join(profile, 'aisling-store.json'))) {
    const data = readJson(path.join(profile, 'aisling-store.json'), code)
    try { validateStoreDataObject(data, code) } catch { throw new Error(code) }
  }
  if (exists(path.join(profile, 'note-formation-jobs.v1.json'))) {
    const jobs = readJson(path.join(profile, 'note-formation-jobs.v1.json'), code)
    validateFormationJobsObject(jobs, code)
  }
  return state
}

/**
 * Classifies an arbitrary target profile directory into:
 * - `fresh`: does not exist or empty 0-entry directory
 * - `initializing`: interrupted Stage 1 first-run initialization
 * - `initialized`: committed Stage 1 Note v2 profile
 * - `unified`: committed P2 unified profile (with legacy archive)
 * - `existing-note-v2`: pre-Stage-1 valid Note v2 profile (e.g. dev/explicit)
 * Any damaged, ambiguous, retired, or unmigrated legacy non-empty state throws fail-closed.
 *
 * @param {string} directory
 * @param {{ scope?: 'user' | 'dev' | 'explicit', source?: string }} [context]
 */
function inspectProfileDirectory(directory, context = {}) {
  const profile = assertCanonicalTargetDirectory(directory)
  if (!fs.existsSync(profile)) {
    return { status: 'fresh', profile }
  }
  const entries = readProfileContentEntries(profile)
  if (entries.length === 1 && entries[0] === initReceiptFile + '.tmp') {
    const file = path.join(profile, entries[0])
    const stat = fs.lstatSync(file)
    check(stat.isFile() && stat.nlink === 1, 'corrupt-memory-profile')
    const receipt = readJson(file, 'corrupt-memory-profile')
    check(receipt?.version === 1 && receipt.phase === 'initializing' && uuid(receipt.id)
      && Number.isSafeInteger(receipt.startedAt) && receipt.startedAt > 0, 'corrupt-memory-profile')
    return { status: 'initializing', profile, receipt }
  }
  if (entries.length === 0) {
    return { status: 'fresh', profile }
  }
  if (exists(path.join(profile, maintenanceFile))) throw new Error('memory-maintenance-active')
  if (exists(path.join(profile, retiredFile))) throw new Error('retired-memory-profile')

  const hasUnified = exists(path.join(profile, UNIFIED_PROFILE_FILE))
  const hasInit = exists(path.join(profile, initReceiptFile))
  if (hasUnified && hasInit) throw new Error('corrupt-memory-profile')

  if (hasUnified || context.source === 'legacy') {
    const receipt = readUnifiedProfile(profile)
    if (!receipt) throw new Error('invalid-unified-memory-profile')
    return { status: 'unified', profile, receipt }
  }

  if (hasInit) {
    const receipt = readInitializedProfile(profile)
    return {
      status: receipt.phase === 'committed' ? 'initialized' : 'initializing',
      profile,
      receipt,
    }
  }

  const migration = readMigration(profile)
  if (migration) {
    if (context.scope === 'explicit' && migration.phase === 'validated'
      && exists(path.join(profile, 'memory-authority'))
      && fs.readFileSync(path.join(profile, 'memory-authority'), 'utf8') === authority
      && exists(databasePath(profile)) && exists(path.join(profile, 'memory-erasure.v2.json'))) {
      return { status: 'existing-note-v2', profile }
    }
    throw new Error('migration-not-committed')
  }

  if (legacyFiles.some(name => exists(path.join(profile, name)))) {
    throw new Error('legacy-memory-profile-cannot-use-v2')
  }
  if (exists(path.join(profile, archiveName))) {
    throw new Error('invalid-unified-memory-profile')
  }

  const authorityFile = path.join(profile, 'memory-authority')
  if (!exists(authorityFile)) {
    if (exists(path.join(profile, 'aisling-store.json'))) {
      throw new Error('legacy-memory-profile-cannot-use-v2')
    }
    if (unmarkedFiles.some(name => exists(path.join(profile, name)))) {
      throw new Error('unmarked-memory-state-requires-migration')
    }
    throw new Error('corrupt-memory-profile')
  }

  if (fs.readFileSync(authorityFile, 'utf8') !== authority) {
    throw new Error('unknown-memory-authority')
  }
  if (!exists(databasePath(profile)) || fs.statSync(databasePath(profile)).size <= 0) {
    throw new Error('corrupt-memory-profile')
  }
  if (exists(path.join(profile, 'aisling-store.json'))) {
    const data = readJson(path.join(profile, 'aisling-store.json'), 'corrupt-memory-profile')
    try { validateStoreDataObject(data, 'corrupt-memory-profile') } catch { throw new Error('corrupt-memory-profile') }
  }
  if (exists(path.join(profile, 'note-formation-jobs.v1.json'))) {
    const jobs = readJson(path.join(profile, 'note-formation-jobs.v1.json'), 'invalid-formation-jobs')
    validateFormationJobsObject(jobs, 'invalid-formation-jobs')
  }
  return { status: 'existing-note-v2', profile }
}

/**
 * Seeds or resumes a `fresh` / `initializing` Note v2 profile idempotently.
 * Never marks `phase: 'committed'` until the Worker has actually initialized LadybugDB.
 */
function prepareSelectedProfile(directory, priorReceipt = undefined) {
  const profile = assertCanonicalTargetDirectory(directory)
  fs.mkdirSync(profile, { recursive: true })
  const canonical = assertCanonicalTargetDirectory(profile)

  const receipt = {
    version: 1,
    id: priorReceipt?.id && uuid(priorReceipt.id) ? priorReceipt.id : randomUUID(),
    phase: 'initializing',
    startedAt: Number.isSafeInteger(priorReceipt?.startedAt) && priorReceipt.startedAt > 0
      ? priorReceipt.startedAt
      : Date.now(),
  }
  const receiptPath = path.join(canonical, initReceiptFile)
  if (!exists(receiptPath)) {
    durable(receiptPath, JSON.stringify(receipt, null, 2))
  }

  const authorityPath = path.join(canonical, 'memory-authority')
  if (!exists(authorityPath)) {
    durable(authorityPath, authority)
  } else {
    check(fs.readFileSync(authorityPath, 'utf8') === authority, 'invalid-initialized-memory-profile')
  }

  const storePath = path.join(canonical, 'aisling-store.json')
  if (!exists(storePath)) {
    durable(storePath, JSON.stringify(defaultInitialDesktopStoreData()))
  }

  const jobsPath = path.join(canonical, 'note-formation-jobs.v1.json')
  if (!exists(jobsPath)) {
    durable(jobsPath, JSON.stringify(defaultInitialFormationJobs()))
  }

  return { profile: canonical, receipt }
}

/**
 * Transitions an `'initializing'` profile to `'committed'` ONLY after Worker startup
 * and Note v2 database creation (`note-v2.lbdb` size > 0) have succeeded.
 */
function commitInitializedProfile(directory) {
  const profile = assertCanonicalTargetDirectory(directory, 'invalid-initialized-memory-profile')
  const state = readInitializedProfile(profile)
  check(state, 'invalid-initialized-memory-profile')
  if (state.phase === 'committed') return state
  check(exists(databasePath(profile)) && fs.statSync(databasePath(profile)).size > 0, 'profile-initialization-failed')
  const committed = {
    version: 1,
    id: state.id,
    phase: 'committed',
    startedAt: state.startedAt,
    committedAt: Math.max(Date.now(), state.startedAt),
  }
  durable(path.join(profile, initReceiptFile), JSON.stringify(committed, null, 2))
  return readInitializedProfile(profile)
}

function directoryEntryCount(directory) {
  return readProfileContentEntries(directory, 'corrupt-memory-profile').length
}

function windowsRuntimeBase(home, env) {
  const local = typeof env.LOCALAPPDATA === 'string' && path.isAbsolute(env.LOCALAPPDATA)
    ? env.LOCALAPPDATA
    : path.join(home, 'AppData', 'Local')
  return path.join(local, FORMAL_PROFILE_NAME)
}

function resolveRuntimeDirectories({ scope, profile, source, app, env, repoRoot, platform, isolatedUserRoot }) {
  const explicitCache = typeof env.AISLING_LOCAL_CACHE_DIR === 'string' && env.AISLING_LOCAL_CACHE_DIR.trim()
    ? assertCanonicalTargetDirectory(env.AISLING_LOCAL_CACHE_DIR.trim(), 'invalid-cache-directory')
    : undefined

  let sessionData
  let logs
  let crashDumps

  if (scope === 'dev') {
    const base = explicitCache || path.join(repoRoot, '.local', DEV_CACHE_DIRNAME)
    sessionData = path.join(base, 'session-data')
    logs = path.join(base, 'logs')
    crashDumps = path.join(base, 'crash-dumps')
  } else if (scope === 'explicit' || isolatedUserRoot) {
    const slot = `${source || 'profile'}-${sha256Hex(profile).slice(0, 12)}`
    const base = explicitCache || path.join(safeGetPath(app, 'temp') || os.tmpdir(), 'asryna-runtime-cache', slot)
    sessionData = path.join(base, 'session-data')
    logs = path.join(base, 'logs')
    crashDumps = path.join(base, 'crash-dumps')
  } else {
    const slot = source === 'legacy' ? 'legacy-note-v2' : 'asryna'
    const home = safeGetPath(app, 'home') || os.homedir()
    if (explicitCache) {
      sessionData = path.join(explicitCache, 'session-data', slot)
      logs = path.join(explicitCache, 'logs')
      crashDumps = path.join(explicitCache, 'crash-dumps')
    } else if (platform === 'win32') {
      const base = windowsRuntimeBase(home, env)
      sessionData = path.join(base, 'SessionData', slot)
      logs = path.join(base, 'Logs')
      crashDumps = path.join(base, 'CrashDumps')
    } else if (platform === 'darwin') {
      sessionData = path.join(home, 'Library', 'Caches', FORMAL_PROFILE_NAME, 'SessionData', slot)
      logs = path.join(home, 'Library', 'Logs', FORMAL_PROFILE_NAME)
      crashDumps = path.join(home, 'Library', 'Caches', FORMAL_PROFILE_NAME, 'CrashDumps')
    } else {
      const xdgCache = typeof env.XDG_CACHE_HOME === 'string' && path.isAbsolute(env.XDG_CACHE_HOME)
        ? env.XDG_CACHE_HOME
        : path.join(home, '.cache')
      const xdgState = typeof env.XDG_STATE_HOME === 'string' && path.isAbsolute(env.XDG_STATE_HOME)
        ? env.XDG_STATE_HOME
        : path.join(home, '.local', 'state')
      sessionData = path.join(xdgCache, FORMAL_PROFILE_NAME, 'session-data', slot)
      logs = path.join(xdgState, FORMAL_PROFILE_NAME, 'logs')
      crashDumps = path.join(xdgCache, FORMAL_PROFILE_NAME, 'crash-dumps')
    }
  }

  check(
    !isPathInside(profile, sessionData)
    && !isPathInside(profile, logs)
    && path.resolve(profile) !== path.resolve(sessionData)
    && path.resolve(profile) !== path.resolve(logs),
    'overlapping-runtime-directories',
  )

  return { sessionData, logs, crashDumps }
}

/**
 * @returns {{
 *   scope: 'user' | 'dev' | 'explicit',
 *   source: string,
 *   profile: string,
 *   legacyPath?: string,
 *   formalPath?: string,
 *   detectedUserProfiles: string[],
 *   sessionData: string,
 *   logs: string,
 *   crashDumps: string,
 * }}
 * @param {Electron.App} app
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   isPackaged?: boolean,
 *   repoRoot?: string,
 *   platform?: NodeJS.Platform,
 * }} [options]
 */
function resolveProfileLayout(app, options = {}) {
  const env = options.env ?? process.env
  const isPackaged = options.isPackaged ?? Boolean(app?.isPackaged)
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : path.resolve(__dirname, '..', '..')
  const platform = options.platform ?? process.platform

  const explicit = typeof env.AISLING_DEV_PROFILE === 'string' && env.AISLING_DEV_PROFILE.trim()
    ? env.AISLING_DEV_PROFILE.trim()
    : undefined
  if (explicit) {
    if (!path.isAbsolute(explicit) || !fs.statSync(explicit, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('dev-profile-must-be-an-existing-absolute-directory')
    }
    const profile = assertCanonicalTargetDirectory(explicit, 'canonical-memory-profile-required')
    const dirs = resolveRuntimeDirectories({ scope: 'explicit', profile, source: 'explicit', app, env, repoRoot, platform, isolatedUserRoot: true })
    return { scope: 'explicit', source: 'explicit', profile, detectedUserProfiles: [], ...dirs }
  }

  const rawAppData = safeGetPath(app, 'appData')
  const rawUserData = safeGetPath(app, 'userData')
  const explicitAppData = typeof env.AISLING_APPDATA_DIR === 'string' && env.AISLING_APPDATA_DIR.trim()
    ? env.AISLING_APPDATA_DIR.trim()
    : undefined
  if (explicitAppData && (!path.isAbsolute(explicitAppData) || !fs.statSync(explicitAppData, { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error('invalid-appdata-directory')
  }

  const redirectedUserData = Boolean(!explicitAppData && rawUserData && (!rawAppData || !isPathInside(rawAppData, rawUserData)))
  const requestedScope = env.AISLING_PROFILE_SCOPE
  if (requestedScope && requestedScope !== 'user' && requestedScope !== 'dev') {
    throw new Error('invalid-profile-scope')
  }

  const useUserScope = isPackaged || requestedScope === 'user' || Boolean(explicitAppData) || (redirectedUserData && requestedScope !== 'dev')

  if (!useUserScope) {
    const profile = assertCanonicalTargetDirectory(path.join(repoRoot, '.local', DEV_PROFILE_DIRNAME))
    const detectedUserProfiles = []
    if (rawAppData && fs.existsSync(rawAppData)) {
      for (const candidate of [
        path.join(rawAppData, ...LEGACY_PROFILE_SEGMENTS),
        path.join(rawAppData, FORMAL_PROFILE_NAME),
      ]) {
        try {
          if (fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory()
            && readProfileContentEntries(candidate).length > 0
            && !exists(path.join(candidate, retiredFile))) {
            detectedUserProfiles.push(candidate)
          }
        } catch {
          // Read-only diagnostic hint must never block development mode.
        }
      }
    }
    const dirs = resolveRuntimeDirectories({ scope: 'dev', profile, source: 'dev', app, env, repoRoot, platform, isolatedUserRoot: false })
    return { scope: 'dev', source: 'dev', profile, detectedUserProfiles, ...dirs }
  }

  let legacyPath
  let formalPath
  const isolatedUserRoot = Boolean(explicitAppData || redirectedUserData)
  if (explicitAppData) {
    const appDataRoot = assertCanonicalTargetDirectory(explicitAppData, 'invalid-appdata-directory')
    legacyPath = path.join(appDataRoot, ...LEGACY_PROFILE_SEGMENTS)
    formalPath = path.join(appDataRoot, FORMAL_PROFILE_NAME)
  } else if (rawAppData && (!rawUserData || isPathInside(rawAppData, rawUserData))) {
    const appDataRoot = assertCanonicalTargetDirectory(rawAppData, 'invalid-appdata-directory')
    legacyPath = path.join(appDataRoot, ...LEGACY_PROFILE_SEGMENTS)
    formalPath = path.join(appDataRoot, FORMAL_PROFILE_NAME)
  } else {
    check(rawUserData && path.isAbsolute(rawUserData), 'invalid-profile-path')
    const normalizedBase = path.normalize(rawUserData)
    legacyPath = `${normalizedBase}-note-v2`
    formalPath = path.join(path.dirname(normalizedBase), FORMAL_PROFILE_NAME)
  }

  const legacyCount = directoryEntryCount(legacyPath)
  const formalCount = directoryEntryCount(formalPath)
  const legacyRetired = legacyCount > 0 && exists(path.join(legacyPath, retiredFile))
  const formalRetired = formalCount > 0 && exists(path.join(formalPath, retiredFile))

  let profile
  let source
  if (legacyCount > 0 && formalCount > 0) {
    if (legacyRetired && formalRetired) throw new Error('retired-memory-profile')
    if (legacyRetired && !formalRetired) {
      profile = formalPath
      source = 'formal'
    } else if (!legacyRetired && formalRetired) {
      profile = legacyPath
      source = 'legacy'
    } else {
      throw Object.assign(new Error('dual-memory-profiles-detected'), { legacyPath, formalPath })
    }
  } else if (legacyCount > 0) {
    if (legacyRetired) throw new Error('retired-memory-profile')
    profile = legacyPath
    source = 'legacy'
  } else {
    if (formalRetired) throw new Error('retired-memory-profile')
    profile = formalPath
    source = 'formal'
  }

  const dirs = resolveRuntimeDirectories({ scope: 'user', profile, source, app, env, repoRoot, platform, isolatedUserRoot })
  return { scope: 'user', source, profile, legacyPath, formalPath, detectedUserProfiles: [], ...dirs }
}

/**
 * Selects, validates, and prepares (or resumes) the active Profile before `app.whenReady()`
 * after acquiring the profile lock in the real Main entry. Test fixtures may initialize in isolation.
 *
 * @param {Electron.App} app
 * @param {Parameters<typeof resolveProfileLayout>[1]} [options]
 */
function configureDefaultProfile(app, options = {}, acquireLock = false) {
  const layout = resolveProfileLayout(app, options)
  if (acquireLock) {
    fs.mkdirSync(layout.profile, { recursive: true })
    app.setPath('userData', layout.profile)
    if (!app.requestSingleInstanceLock()) throw new Error('The Asryna Profile is already in use by another instance.')
  }
  const inspected = inspectProfileDirectory(layout.profile, { scope: layout.scope, source: layout.source })

  let status = inspected.status
  let receipt = inspected.receipt
  let canonicalProfile = inspected.profile

  if (status === 'fresh' || status === 'initializing') {
    const prepared = prepareSelectedProfile(canonicalProfile, receipt)
    canonicalProfile = prepared.profile
    receipt = prepared.receipt
    status = 'initializing'
  } else {
    canonicalProfile = fs.realpathSync(canonicalProfile)
  }

  fs.mkdirSync(layout.sessionData, { recursive: true })
  fs.mkdirSync(layout.logs, { recursive: true })
  fs.mkdirSync(layout.crashDumps, { recursive: true })

  app.setPath('userData', canonicalProfile)
  app.setPath('sessionData', layout.sessionData)
  safeSetPath(app, 'logs', layout.logs)
  safeSetPath(app, 'crashDumps', layout.crashDumps)

  return {
    scope: layout.scope,
    source: layout.source,
    profile: canonicalProfile,
    sessionData: layout.sessionData,
    logs: layout.logs,
    crashDumps: layout.crashDumps,
    status,
    receipt,
    detectedUserProfiles: layout.detectedUserProfiles,
    requireUnifiedProfile: layout.source === 'legacy' || status === 'unified',
  }
}

module.exports = {
  windowsRuntimeBase,
  configureDefaultProfile,
  resolveProfileLayout,
  inspectProfileDirectory,
  prepareSelectedProfile,
  commitInitializedProfile,
  readUnifiedProfile,
  readInitializedProfile,
  defaultInitialDesktopConfig,
  defaultInitialDesktopStoreData,
  lockEntries,
  isKnownLockEntry,
  readProfileContentEntries,
  directoryEntryCount,
  retiredFile,
  archiveName,
  maintenanceFile,
  initReceiptFile,
  receiptFile: UNIFIED_PROFILE_FILE,
  LEGACY_PROFILE_SEGMENTS,
  FORMAL_PROFILE_NAME,
  DEV_PROFILE_DIRNAME,
  DEV_CACHE_DIRNAME,
}
