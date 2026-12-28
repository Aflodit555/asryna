/**
 * Shared migration and bounds helpers for Memory and Desktop Awareness config.
 * Legacy Memory sub-switches (`formationEnabled`, `noteRecallEnabled`,
 * `organizationEnabled`) are ONLY inspected at this boundary and stripped before
 * formal runtime use. Inconsistent legacy switches never silently expand
 * memory recording or recall permissions.
 */

export const DESKTOP_COOLDOWN_MIN = 10
export const DESKTOP_COOLDOWN_MAX = 180
export const DESKTOP_COOLDOWN_LEGACY_MAX = 300
export const DESKTOP_COOLDOWN_STEP = 5
export const DESKTOP_COOLDOWN_DEFAULT = 30

export function hasLegacyMemoryFields(rawMemory) {
  if (!rawMemory || typeof rawMemory !== 'object' || Array.isArray(rawMemory))
    return false
  return Object.hasOwn(rawMemory, 'formationEnabled')
    || Object.hasOwn(rawMemory, 'noteRecallEnabled')
    || Object.hasOwn(rawMemory, 'organizationEnabled')
}

/**
 * Resolves unified `memory.enabled` from raw persisted storage.
 * - Clean (post-migration) configs without legacy sub-switches read `enabled` directly.
 * - Legacy v0.4.x configs with `formationEnabled` or `noteRecallEnabled` remain enabled
 *   ONLY when the user had already authorized all unified capabilities together
 *   (`enabled === true && formationEnabled === true && noteRecallEnabled === true`).
 *   Any partial/inconsistent legacy combination migrates safely to `false`.
 */
export function migrateMemoryEnabled(rawMemory, defaultEnabled = false) {
  if (!rawMemory || typeof rawMemory !== 'object' || Array.isArray(rawMemory))
    return defaultEnabled === true
  const hasSubSwitches = Object.hasOwn(rawMemory, 'formationEnabled')
    || Object.hasOwn(rawMemory, 'noteRecallEnabled')
  if (!hasSubSwitches)
    return rawMemory.enabled === undefined ? defaultEnabled === true : rawMemory.enabled === true
  return rawMemory.enabled === true
    && rawMemory.formationEnabled === true
    && rawMemory.noteRecallEnabled === true
}

/**
 * Normalizes Desktop Awareness cooldown seconds.
 * - New / edited values are strictly clamped to [10, 180] in 5s steps.
 * - Existing legacy values in (180, 300] can be preserved when `allowLegacy: true`
 *   so upgrades do not silently increase a user's autonomous speaking frequency.
 */
export function normalizeDesktopCooldown(value, options = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return DESKTOP_COOLDOWN_DEFAULT
  const upper = options.allowLegacy ? DESKTOP_COOLDOWN_LEGACY_MAX : DESKTOP_COOLDOWN_MAX
  const rounded = Math.round(value / DESKTOP_COOLDOWN_STEP) * DESKTOP_COOLDOWN_STEP
  return Math.max(DESKTOP_COOLDOWN_MIN, Math.min(upper, rounded))
}
