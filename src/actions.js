// Top-level user actions. Each takes an explicit windowId (resolved by the
// popup) so nothing here depends on service-worker "current window" guessing.

import { getOptions } from "./options-store.js";
import { classifyTab } from "./classifier.js";
import { normalizeGroupTitle, normalizeDuplicateUrl, getTabUrl } from "./url-utils.js";
import {
  NO_GROUP,
  queryTabs,
  queryScopedTabs,
  getGroup,
  updateGroup,
  removeTabs,
  addTabsToGroup,
  createGroup,
  resolveWindowIds
} from "./chrome-api.js";
import {
  findTargetGroup,
  mergeDuplicateGroups,
  packGroups,
  sortTabsWithinGroups,
  sortTabRange
} from "./groups.js";
import { getTabComparator } from "./tab-sort.js";
import {
  getTargetTabs,
  ungroupStaleTabs,
  collapseManagedGroups
} from "./reconcile.js";
import { debug } from "./logger.js";

/**
 * Group matching tabs into tab groups, reconciling with existing groups and
 * then packing groups to the configured side.
 * @param {number} [windowId]
 * @param {AbortSignal} [signal]
 * @param {boolean} [expectedActiveWindowOnly] scope displayed in the popup
 */
export async function groupTabs(windowId, signal, expectedActiveWindowOnly) {
  const options = await getOptions(signal);
  signal?.throwIfAborted();
  if (expectedActiveWindowOnly !== undefined && expectedActiveWindowOnly !== options.activeWindowOnly) {
    throw new Error("Grouping scope changed. Check the updated scope and try again.");
  }
  debug("groupTabs start", { windowId, activeWindowOnly: options.activeWindowOnly });

  const scope = { rules: options.rules, activeWindowOnly: options.activeWindowOnly, windowId, signal };
  const stale = await ungroupStaleTabs(options, windowId, signal);
  const preMerge = await mergeDuplicateGroups(scope);

  // Read the tabs after the merge so each tab's groupId is current. Buckets
  // hold disjoint tabs, so one bucket's grouping can't change another's.
  const tabs = await getTargetTabs(options, windowId);

  // Bucket tabs by (window, rule).
  const buckets = new Map();
  for (const tab of tabs) {
    const rule = classifyTab(tab, options.rules);
    if (!rule) {
      continue;
    }
    const key = `${tab.windowId}:${normalizeGroupTitle(rule.name)}`;
    const bucket = buckets.get(key) || { windowId: tab.windowId, rule, tabs: [] };
    bucket.tabs.push(tab);
    buckets.set(key, bucket);
  }

  let groupedTabCount = 0;
  let groupedCount = 0;
  let failedGroupUpdates = stale.failedGroupUpdates + preMerge.failedGroupUpdates;
  let failedGroupTabs = 0;

  for (const bucket of buckets.values()) {
    signal?.throwIfAborted();
    const tabIds = bucket.tabs.map((tab) => tab.id);
    let target = await findTargetGroup(bucket.windowId, bucket.rule, options.rules);
    let bucketFailed = 0;

    if (!target) {
      const groupId = await createGroup(bucket.windowId, tabIds, signal);
      target = groupId != null ? await getGroup(groupId) : null;
      if (!target) {
        failedGroupTabs += tabIds.length;
        continue;
      }
    } else {
      const idsToAdd = bucket.tabs.filter((tab) => tab.groupId !== target.id).map((tab) => tab.id);
      const result = await addTabsToGroup(target.id, idsToAdd, bucket.windowId, signal);
      failedGroupTabs += result.failed;
      bucketFailed = result.failed;
    }

    // Don't collapse here: the sort step below still moves tabs inside these
    // groups. collapseManagedGroups collapses them once, after all moves.
    // Leave collapsed state untouched when collapseGroups is off so manually
    // collapsed groups aren't force-expanded on every run.
    const updated = await updateGroup(target.id, {
      title: bucket.rule.name,
      color: bucket.rule.color || "grey"
    }, signal);
    if (!updated) failedGroupUpdates += 1;
    if (bucket.tabs.length > bucketFailed) {
      groupedCount += 1;
      groupedTabCount += bucket.tabs.length - bucketFailed;
    }
  }

  // Chrome may keep an emptied duplicate group alive briefly; merge again.
  const postMerge = await mergeDuplicateGroups(scope);
  failedGroupUpdates += postMerge.failedGroupUpdates;

  // Use one settings snapshot for the whole run. The merge just completed.
  let sortResult;
  if (options.sortAfterGrouping) {
    sortResult = await sortWithOptions(options, { ...scope, mergeDuplicates: false });
  } else {
    const pack = await packGroups({ ...scope, groupPosition: options.groupPosition });
    sortResult = { moved: 0, failedTabMoves: 0, groupsMoved: pack.moved, failedGroupMoves: pack.failed };
  }

  if (options.collapseGroups) {
    const collapse = await collapseManagedGroups(options, windowId, signal);
    failedGroupUpdates += collapse.failed;
  }

  return {
    groups: groupedCount,
    failedGroupUpdates,
    failedTabMoves: stale.failedTabMoves + sortResult.failedTabMoves,
    tabs: groupedTabCount,
    ungrouped: stale.ungrouped,
    failedUngroup: stale.failed,
    mergedGroups: preMerge.merged + postMerge.merged,
    failedMerge: preMerge.failed + postMerge.failed,
    failedGroupTabs,
    moved: sortResult.moved,
    groupsMoved: sortResult.groupsMoved,
    failedGroupMoves: sortResult.failedGroupMoves
  };
}

/**
 * Sort tabs: pack groups to the configured side, then order both ungrouped
 * tabs and the tabs inside each group using the configured tab sort method.
 * @param {{ activeWindowOnly?: boolean, windowId?: number, mergeDuplicates?: boolean, signal?: AbortSignal }} params
 */
export async function sortTabs(params = {}) {
  const options = await getOptions(params.signal);
  return sortWithOptions(options, params);
}

async function sortWithOptions(options, { activeWindowOnly = true, windowId, mergeDuplicates = true, signal }) {
  signal?.throwIfAborted();
  const toLeft = options.groupPosition === "left";
  const compareTabs = getTabComparator(options.rules, options.tabSortMethod);
  debug("sortTabs start", {
    activeWindowOnly,
    windowId,
    groupPosition: options.groupPosition,
    tabSortMethod: options.tabSortMethod
  });

  const scope = { activeWindowOnly, windowId, signal };
  const merge = mergeDuplicates
    ? await mergeDuplicateGroups({ ...scope, rules: options.rules })
    : { merged: 0, failed: 0, failedGroupUpdates: 0 };
  const pack = await packGroups({ ...scope, rules: options.rules, groupPosition: options.groupPosition });
  const withinGroups = await sortTabsWithinGroups({ ...scope, compareTabs });
  const windowIds = await resolveWindowIds(activeWindowOnly, windowId);
  let moved = withinGroups.moved;
  let failedTabMoves = withinGroups.failed;

  for (const wid of windowIds) {
    signal?.throwIfAborted();
    const tabs = await queryTabs(wid);
    const pinnedCount = tabs.filter((tab) => tab.pinned).length;

    // When groups are on the left, ungrouped tabs start after the group block.
    const groupTabCount = toLeft
      ? tabs.filter((tab) => !tab.pinned && tab.groupId !== NO_GROUP).length
      : 0;
    const ungroupedStart = toLeft ? pinnedCount + groupTabCount : pinnedCount;

    const current = tabs
      .filter((tab) => !tab.pinned && tab.groupId === NO_GROUP)
      .sort((a, b) => a.index - b.index);

    // Target indices below assume the group block is cleanly packed, so the
    // ungrouped tabs occupy exactly [ungroupedStart, ungroupedStart + n). If a
    // group move failed and a group still sits among the ungrouped tabs, a
    // computed target could land inside that group's range and the browser
    // would add the moved tab to it — so skip sorting this window's ungrouped
    // tabs instead.
    const contiguous = current.every((tab, i) => tab.index === ungroupedStart + i);
    if (!contiguous) {
      debug("sortTabs: ungrouped tabs not contiguous, skipping window", { windowId: wid });
      continue;
    }

    const result = await sortTabRange(current, compareTabs, signal);
    moved += result.moved;
    failedTabMoves += result.failed;
  }

  debug("sortTabs done", { moved, groupsMoved: pack.moved });

  return {
    moved,
    failedTabMoves,
    failedGroupUpdates: merge.failedGroupUpdates,
    groupsMoved: pack.moved,
    failedGroupMoves: pack.failed,
    mergedGroups: merge.merged,
    failedMerge: merge.failed
  };
}

// Keep protected pins first, then active tabs (the caller's first), then
// other pins and finally the earliest window/index. Return id -> match key
// so a retry can check that each tab is still a duplicate of the same page.
function duplicateCandidates(tabs, options, windowId) {
  const ranked = [...tabs].sort((a, b) => {
    if (options.skipPinnedTabs && a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    if (a.active !== b.active) {
      return a.active ? -1 : 1;
    }
    if (a.active && windowId != null && (a.windowId === windowId) !== (b.windowId === windowId)) {
      return a.windowId === windowId ? -1 : 1;
    }
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    if (a.windowId !== b.windowId) {
      return a.windowId - b.windowId;
    }
    return a.index - b.index;
  });

  const seen = new Set();
  const candidates = new Map();
  for (const tab of ranked) {
    const url = normalizeDuplicateUrl(getTabUrl(tab), options.duplicateMatch);
    if (!url || !Number.isInteger(tab.id)) {
      continue;
    }
    // The same URL can represent separate accounts in different browsing contexts.
    const key = JSON.stringify([Boolean(tab.incognito), tab.cookieStoreId, url]);
    if (seen.has(key)) {
      if (options.skipPinnedTabs && tab.pinned) {
        continue; // never close a pinned tab, even if it's the "duplicate"
      }
      candidates.set(tab.id, key);
    } else {
      seen.add(key);
    }
  }
  return candidates;
}

/** Close duplicate web tabs within the configured window scope. */
export async function closeDuplicateTabs(windowId, signal, expectedScope, expectedCount) {
  const options = await getOptions(signal);
  signal?.throwIfAborted();
  // The action may have waited behind a long sort after the popup rendered.
  if (expectedScope !== undefined && expectedScope !== options.closeDuplicateScope) {
    throw new Error("Duplicate scope changed. Check the updated scope and try again.");
  }
  const activeOnly = options.closeDuplicateScope === "activeWindow";
  const tabs = await queryScopedTabs(activeOnly, windowId);
  const candidates = duplicateCandidates(tabs, options, windowId);
  const closeIds = [...candidates.keys()];
  if (expectedCount !== undefined && closeIds.length > expectedCount) {
    throw new Error("More duplicates found. Review the updated count and try again.");
  }
  if (closeIds.length === 0) {
    return { closed: 0, failed: 0 };
  }

  const batchOk = await removeTabs(closeIds, signal);
  if (batchOk) {
    return { closed: closeIds.length, failed: 0 };
  }

  // A rejected batch may have removed some tabs. Recheck both the keepers
  // and the candidates before issuing individual requests. A tab moved out
  // of scope is still open, so don't count it as closed.
  signal?.throwIfAborted();
  const allowed = new Set(await resolveWindowIds(activeOnly, windowId));
  const live = await queryTabs();
  const open = new Set(live.map((tab) => tab.id));
  const scoped = live.filter((tab) => allowed.has(tab.windowId));
  const remaining = duplicateCandidates(scoped, options, windowId);
  const retryIds = closeIds.filter((id) => remaining.get(id) === candidates.get(id));
  const results = await Promise.all(retryIds.map((id) => removeTabs(id, signal)));
  const closed = closeIds.filter((id) => !open.has(id)).length + results.filter(Boolean).length;
  return { closed, failed: closeIds.length - closed };
}

/**
 * Preview how the current rules would bucket the in-scope tabs, for the popup.
 * @param {number} [windowId]
 * @param {AbortSignal} [signal]
 */
export async function getPreviewTabs(windowId, signal) {
  const options = await getOptions(signal);
  signal?.throwIfAborted();
  // Take one snapshot, even when grouping and deduplication have different scopes.
  const windows = new Set(await resolveWindowIds(false, windowId));
  const dedupeActive = options.closeDuplicateScope === "activeWindow";
  const activeOnly = options.activeWindowOnly && dedupeActive;
  const all = activeOnly
    ? (windows.has(windowId) ? await queryTabs(windowId) : [])
    : (await queryTabs()).filter((tab) => windows.has(tab.windowId));
  signal?.throwIfAborted();
  const active = all.filter((tab) => tab.windowId === windowId);
  const grouping = options.activeWindowOnly ? active : all;
  const duplicates = duplicateCandidates(dedupeActive ? active : all, options, windowId);
  const counts = new Map();
  const groups = new Set();
  let matched = 0;
  let skippedPinned = 0;

  for (const tab of grouping) {
    if (options.skipPinnedTabs && tab.pinned) {
      skippedPinned++;
      continue;
    }
    const rule = classifyTab(tab, options.rules);
    if (rule) {
      counts.set(rule, (counts.get(rule) || 0) + 1);
      groups.add(`${tab.windowId}:${normalizeGroupTitle(rule.name)}`);
      matched++;
    }
  }

  const total = grouping.length - skippedPinned;
  const rows = options.rules.flatMap((rule, index) => counts.has(rule)
    ? [{ name: rule.name, color: rule.color, index, count: counts.get(rule) }]
    : []);
  if (total > matched) {
    rows.push({ name: "Ungrouped", count: total - matched, unmatched: true });
  }
  return {
    activeWindowOnly: options.activeWindowOnly,
    closeDuplicateScope: options.closeDuplicateScope,
    sortAfterGrouping: options.sortAfterGrouping,
    duplicateCount: duplicates.size,
    windowCount: windows.size,
    groupCount: groups.size,
    total, matched, skippedPinned, counts: rows
  };
}
