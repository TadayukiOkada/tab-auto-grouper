// A thin, defensive wrapper over the tabs/tabGroups/windows WebExtension APIs
// (Chrome and Firefox alike, via extensionApi from ./runtime.js).
//
// Goals:
//   • Never call extensionApi.windows.getCurrent() or use { currentWindow: true }
//     from the background service worker/event page. It has no window of its
//     own, so "current window" resolution there is unreliable. Callers always
//     pass an explicit windowId (resolved by the popup, which does have a window).
//   • Centralize the retry/settle logic for the handful of operations that can
//     transiently fail while the tab strip is mid-rearrangement.
//   • Provide small typed helpers (group tab counts, group lookups) so the
//     higher-level modules read clearly.

import { debug, error } from "./logger.js";
import { extensionApi } from "./runtime.js";

/** tabGroups.TAB_GROUP_ID_NONE, resolved defensively. */
export const NO_GROUP = extensionApi?.tabGroups?.TAB_GROUP_ID_NONE ?? -1;

/** Await a fixed delay. Used to let the tab strip settle between operations. */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** All normal browser windows' ids. */
export async function getAllNormalWindowIds() {
  const windows = await extensionApi.windows.getAll({ windowTypes: ["normal"] });
  return windows.map((win) => win.id);
}

/**
 * Resolve the set of window ids an action should operate on.
 * @param {boolean} activeWindowOnly
 * @param {number|undefined} windowId explicit id from the popup
 * @returns {Promise<number[]>}
 */
export async function resolveWindowIds(activeWindowOnly, windowId) {
  if (activeWindowOnly) {
    if (windowId == null) {
      return [];
    }
    // Tab groups only exist in normal windows; ignore popup/app/devtools
    // windows (e.g. the keyboard shortcut fired from one), matching the
    // all-windows path below.
    try {
      const win = await extensionApi.windows.get(windowId);
      return win?.type === "normal" ? [windowId] : [];
    } catch {
      return [];
    }
  }
  return getAllNormalWindowIds();
}

/**
 * Query tabs in a window (or all windows when windowId is null/undefined).
 * @param {number|undefined} windowId
 * @returns {Promise<chrome.tabs.Tab[]>}
 */
export async function queryTabs(windowId) {
  return extensionApi.tabs.query(windowId != null ? { windowId } : {});
}

/**
 * Query tab groups in a window (or all windows).
 * @param {number|undefined} windowId
 * @returns {Promise<chrome.tabGroups.TabGroup[]>}
 */
export async function queryGroups(windowId) {
  return extensionApi.tabGroups.query(windowId != null ? { windowId } : {});
}

/**
 * Query tabs scoped either to a specific window (when activeWindowOnly is true)
 * or across all normal windows (ignoring popup/app/devtools windows).
 * @param {boolean} activeWindowOnly
 * @param {number|undefined} windowId
 * @returns {Promise<chrome.tabs.Tab[]>}
 */
export async function queryScopedTabs(activeWindowOnly, windowId) {
  const windowIds = await resolveWindowIds(activeWindowOnly, windowId);
  if (windowIds.length === 0) {
    return [];
  }
  if (activeWindowOnly) {
    return queryTabs(windowIds[0]);
  }
  const allowed = new Set(windowIds);
  const allTabs = await queryTabs(undefined);
  return allTabs.filter((tab) => allowed.has(tab.windowId));
}

/**
 * Query tab groups scoped either to a specific window (when activeWindowOnly
 * is true) or across all normal windows.
 * @param {boolean} activeWindowOnly
 * @param {number|undefined} windowId
 * @returns {Promise<chrome.tabGroups.TabGroup[]>}
 */
export async function queryScopedGroups(activeWindowOnly, windowId) {
  const windowIds = await resolveWindowIds(activeWindowOnly, windowId);
  if (windowIds.length === 0) {
    return [];
  }
  if (activeWindowOnly) {
    return queryGroups(windowIds[0]);
  }
  const allowed = new Set(windowIds);
  const allGroups = await queryGroups(undefined);
  return allGroups.filter((group) => allowed.has(group.windowId));
}

/**
 * Get a group by id, or null if it no longer exists.
 * @param {number} groupId
 * @returns {Promise<chrome.tabGroups.TabGroup | null>}
 */
export async function getGroup(groupId) {
  try {
    return await extensionApi.tabGroups.get(groupId);
  } catch {
    return null;
  }
}

/**
 * Size and starting index of a group within a window.
 * @param {number} windowId
 * @param {number} groupId
 * @returns {Promise<{ size: number, start: number | null }>}
 */
export async function getGroupTabInfo(windowId, groupId) {
  const groupTabs = (await extensionApi.tabs.query({ windowId, groupId })).sort((a, b) => a.index - b.index);
  return {
    size: groupTabs.length,
    start: groupTabs.length > 0 ? groupTabs[0].index : null
  };
}

/**
 * All tabs in a group, sorted by their current index within the window.
 * @param {number} windowId
 * @param {number} groupId
 * @returns {Promise<chrome.tabs.Tab[]>}
 */
export async function queryGroupTabs(windowId, groupId) {
  return (await extensionApi.tabs.query({ windowId, groupId })).sort((a, b) => a.index - b.index);
}

/** Update a group's title/color/collapsed state. Best-effort. */
export async function updateGroup(groupId, props, signal) {
  signal?.throwIfAborted();
  try {
    await extensionApi.tabGroups.update(groupId, props);
    return true;
  } catch (err) {
    error("tabGroups.update failed", groupId, props, err);
    return false;
  }
}

/** Collapse a group. Best-effort. */
export async function collapseGroup(groupId, signal) {
  return updateGroup(groupId, { collapsed: true }, signal);
}

/**
 * Move a group to an index (or -1 for the end). One call, trusting Chrome to
 * snap an out-of-range index to the nearest valid boundary — verifying the
 * exact resulting index and retrying is what previously wedged group moves.
 * @returns {Promise<boolean>} whether the move call succeeded
 */
export async function moveGroup(groupId, index, signal) {
  signal?.throwIfAborted();
  try {
    await extensionApi.tabGroups.move(groupId, { index });
    return true;
  } catch (err) {
    error("tabGroups.move failed", groupId, index, err);
    return false;
  }
}

/** Move a single tab to an index. Best-effort. */
export async function moveTab(tabId, index, signal) {
  signal?.throwIfAborted();
  try {
    await extensionApi.tabs.move(tabId, { index });
    return true;
  } catch (err) {
    error("tabs.move failed", tabId, index, err);
    return false;
  }
}

/** Ungroup one or more tabs. Best-effort. */
export async function ungroupTabs(tabIds, signal) {
  signal?.throwIfAborted();
  const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
  try {
    await extensionApi.tabs.ungroup(ids);
    return true;
  } catch (err) {
    error("tabs.ungroup failed", ids, err);
    return false;
  }
}

/** Remove (close) one or more tabs. Best-effort. */
export async function removeTabs(tabIds, signal) {
  signal?.throwIfAborted();
  const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
  if (ids.length === 0) {
    return true;
  }
  try {
    await extensionApi.tabs.remove(ids);
    return true;
  } catch (err) {
    error("tabs.remove failed", ids, err);
    return false;
  }
}

/** Dedupe + keep only integer tab ids. Guards the group APIs from bad input. */
function sanitizeTabIds(tabIds) {
  return [...new Set(tabIds)].filter((id) => Number.isInteger(id));
}

// Retry transient tab-strip failures without detaching tabs first. If all
// attempts fail, tabs in a manual group should still belong to that group.
async function groupWithRetry(params, windowId, signal) {
  const { tabIds, groupId } = params;
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    if (attempt > 0) {
      await sleep(80);
      signal?.throwIfAborted();
      if (groupId != null && (await getGroup(groupId))?.windowId !== windowId) {
        return null;
      }
      let live;
      try {
        live = new Set((await queryTabs(windowId)).map((tab) => tab.id));
      } catch (err) {
        debug("Skipping group retry, window unavailable", windowId, err?.message);
        return null;
      }
      if (!tabIds.every((id) => live.has(id))) {
        return null;
      }
    }
    signal?.throwIfAborted();
    try {
      return await extensionApi.tabs.group(params);
    } catch (err) {
      if (attempt === 2) {
        error("tabs.group failed after retries", tabIds, err);
        return null;
      }
      debug("tabs.group rejected, retrying", tabIds, err?.message);
    }
  }
}

/**
 * Add tabs to an existing group.
 * @returns {Promise<{ added: number, failed: number }>}
 */
export async function addTabsToGroup(groupId, tabIds, windowId, signal) {
  const ids = sanitizeTabIds(tabIds);
  if (ids.length === 0) {
    return { added: 0, failed: 0 };
  }
  const result = await groupWithRetry({ groupId, tabIds: ids }, windowId, signal);
  return result == null ? { added: 0, failed: ids.length } : { added: ids.length, failed: 0 };
}

/**
 * Create a new group in a window from the given tabs, with retries.
 * @returns {Promise<number | null>} new group id, or null on failure
 */
export async function createGroup(windowId, tabIds, signal) {
  const ids = sanitizeTabIds(tabIds);
  if (ids.length === 0) {
    return null;
  }
  return groupWithRetry({ tabIds: ids, createProperties: { windowId } }, windowId, signal);
}
