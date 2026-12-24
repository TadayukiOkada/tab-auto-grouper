// Barrel module: re-exports the public API from the refactored src/ modules.
//
// This gives callers a single stable import surface; options.js imports from
// "./shared.js". background.js and popup.js (and new code) may import directly
// from the specific src/ modules instead.

export {
  STORAGE_KEY,
  SCHEMA_VERSION,
  GROUP_COLORS,
  GROUP_POSITIONS,
  DUPLICATE_MATCH_MODES,
  DUPLICATE_SCOPES,
  TAB_SORT_METHODS,
  DEFAULT_RULES,
  DEFAULT_OPTIONS
} from "./src/constants.js";

export { classifyTab, tabSortKey } from "./src/classifier.js";

export { getOptions, saveOptions, importOptions, resetOptions, mergeOptions } from "./src/options-store.js";

export { validateRules, validateRule, ValidationError } from "./src/validation.js";

export { groupTabs, sortTabs, closeDuplicateTabs, getPreviewTabs } from "./src/actions.js";

export { setDebug, isDebugEnabled, initDebugFlag } from "./src/logger.js";
