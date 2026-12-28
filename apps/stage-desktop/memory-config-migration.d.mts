export const DESKTOP_COOLDOWN_MIN: 10
export const DESKTOP_COOLDOWN_MAX: 180
export const DESKTOP_COOLDOWN_LEGACY_MAX: 300
export const DESKTOP_COOLDOWN_STEP: 5
export const DESKTOP_COOLDOWN_DEFAULT: 30

export function hasLegacyMemoryFields(rawMemory: unknown): boolean
export function migrateMemoryEnabled(rawMemory: unknown, defaultEnabled?: boolean): boolean
export function normalizeDesktopCooldown(value: unknown, options?: { allowLegacy?: boolean }): number
