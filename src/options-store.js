// Settings persistence and normalization. Owns the single source of truth for
// how raw stored data becomes a well-formed options object.

import {
  STORAGE_KEY,
  SCHEMA_VERSION,
  DEFAULT_OPTIONS,
  GROUP_COLORS,
  LOCAL_STORAGE_QUOTA_BYTES
} from "./constants.js";
import {
  isPlainObject,
  toStringArray,
  validateRules,
  validateOptions,
  oneOf,
  ENUMS,
  ValidationError
} from "./validation.js";
import { debug } from "./logger.js";
import { extensionApi } from "./runtime.js";

/** Deep clone via structured JSON. Options are plain data, so this is safe. */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Normalize a single rule into a consistent shape: known fields only, arrays
 * coerced to clean string arrays, color defaulted to grey.
 */
function normalizeRule(rule) {
  return {
    name: typeof rule.name === "string" ? rule.name.trim() : "",
    color: oneOf(rule.color, GROUP_COLORS, "grey"),
    domains: toStringArray(rule.domains),
    urlIncludes: toStringArray(rule.urlIncludes),
    titleKeywords: toStringArray(rule.titleKeywords),
    catchAll: rule.catchAll === true
  };
}

/**
 * Merge arbitrary stored data over defaults, sanitizing enum-like fields and
 * normalizing rules. Never throws — returns a usable options object even for
 * junk input, so the extension degrades gracefully. (Strict validation is a
 * separate step used on save/import.)
 * @param {unknown} stored
 * @returns {typeof DEFAULT_OPTIONS}
 */
export function mergeOptions(stored) {
  const base = clone(DEFAULT_OPTIONS);
  if (!isPlainObject(stored)) {
    return base;
  }

  const rules = Array.isArray(stored.rules)
    ? stored.rules.filter(isPlainObject).map(normalizeRule)
    : base.rules;
  // Catch-all rules always sort/pack last (an import can place one mid-array).
  rules.sort((a, b) => Boolean(a.catchAll) - Boolean(b.catchAll));

  const merged = {
    schemaVersion: SCHEMA_VERSION,
    rules,
    activeWindowOnly: typeof stored.activeWindowOnly === "boolean" ? stored.activeWindowOnly : base.activeWindowOnly,
    collapseGroups: typeof stored.collapseGroups === "boolean" ? stored.collapseGroups : base.collapseGroups,
    // Schema 2 used only collapseGroups. Preserve both old choices by default.
    keepActiveGroupOpen: stored.collapseGroups !== false && stored.keepActiveGroupOpen === true,
    closeDuplicateScope: oneOf(stored.closeDuplicateScope, ENUMS.DUPLICATE_SCOPES, base.closeDuplicateScope),
    duplicateMatch: oneOf(stored.duplicateMatch, ENUMS.DUPLICATE_MATCH_MODES, base.duplicateMatch),
    skipPinnedTabs: typeof stored.skipPinnedTabs === "boolean" ? stored.skipPinnedTabs : base.skipPinnedTabs,
    sortAfterGrouping: typeof stored.sortAfterGrouping === "boolean" ? stored.sortAfterGrouping : base.sortAfterGrouping,
    groupPosition: oneOf(stored.groupPosition, ENUMS.GROUP_POSITIONS, base.groupPosition),
    tabSortMethod: oneOf(stored.tabSortMethod, ENUMS.TAB_SORT_METHODS, base.tabSortMethod)
  };

  return merged;
}

/**
 * Read options, preferring local storage. Transparently migrates settings
 * written by older versions that used sync storage.
 * @returns {Promise<typeof DEFAULT_OPTIONS>}
 */
export async function getOptions(signal) {
  const local = await extensionApi.storage.local.get(STORAGE_KEY);
  if (local?.[STORAGE_KEY]) {
    return mergeOptions(local[STORAGE_KEY]);
  }

  signal?.throwIfAborted();
  let sync;
  try {
    sync = await extensionApi.storage.sync.get(STORAGE_KEY);
  } catch (err) {
    // Legacy sync storage can be disabled or unavailable.
    debug("storage.sync read failed, skipping migration", err?.message);
  }
  if (!sync?.[STORAGE_KEY]) {
    return mergeOptions(null);
  }

  const migrated = mergeOptions(sync[STORAGE_KEY]);
  signal?.throwIfAborted();
  try {
    await extensionApi.storage.local.set({ [STORAGE_KEY]: migrated });
    debug("migrated settings from sync to local storage");
  } catch (err) {
    // Do not widen the action's scope just because persisting the copy failed.
    debug("storage.local migration failed, using sync settings", err?.message);
  }
  return migrated;
}

/**
 * Validate and normalize before asking to overwrite any saved settings.
 * Throws ValidationError on invalid rules or oversized payloads.
 * @param {unknown} options
 * @returns {typeof DEFAULT_OPTIONS}
 */
function prepareOptions(options) {
  // Validate the raw input before mergeOptions' lenient normalization, which
  // would otherwise fall back to the default rules for a missing `rules`
  // array, coerce invalid colors to grey, and drop malformed rule entries.
  if (!isPlainObject(options)) {
    throw new ValidationError("Settings must be a JSON object.");
  }
  if (!Array.isArray(options.rules)) {
    throw new ValidationError('Settings must include a "rules" array.');
  }
  validateRules(options.rules);
  validateOptions(options);
  const normalized = mergeOptions(options);

  const payload = JSON.stringify({ [STORAGE_KEY]: normalized });
  const payloadBytes = new TextEncoder().encode(payload).length;
  if (payloadBytes > LOCAL_STORAGE_QUOTA_BYTES) {
    throw new ValidationError(
      `Settings exceed the local storage limit (${payloadBytes} / ${LOCAL_STORAGE_QUOTA_BYTES} bytes). ` +
        "Reduce the number of rules or keywords."
    );
  }

  return normalized;
}

async function persistOptions(normalized) {
  await extensionApi.storage.local.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

export async function saveOptions(options) {
  return persistOptions(prepareOptions(options));
}

/** A bare rules array replaces only the rules. Return null on cancellation. */
export async function importOptions(parsed, confirmImport) {
  const rulesOnly = Array.isArray(parsed);
  const candidate = rulesOnly ? { ...(await getOptions()), rules: parsed } : parsed;
  const normalized = prepareOptions(candidate);
  const confirmed = await confirmImport({ rulesOnly, ruleCount: normalized.rules.length });
  if (!confirmed) {
    return null;
  }
  return persistOptions(normalized);
}

/**
 * Reset to defaults and clear any legacy synced copy.
 * @returns {Promise<typeof DEFAULT_OPTIONS>}
 */
export async function resetOptions() {
  const defaults = clone(DEFAULT_OPTIONS);
  await extensionApi.storage.local.set({ [STORAGE_KEY]: defaults });
  try {
    await extensionApi.storage.sync.remove(STORAGE_KEY);
  } catch {
    // Legacy cleanup is best-effort.
  }
  return defaults;
}
