// Tab selection and reconciliation helpers used by the grouping actions:
//   • choosing which tabs an action operates on (honoring active-window and
//     skip-pinned settings),
//   • ungrouping tabs that no longer belong to their managed group,
//   • collapsing managed groups.

import { normalizeGroupTitle } from "./url-utils.js";
import { classifyTab } from "./classifier.js";
import { ruleByTitleMap } from "./groups.js";
import {
  NO_GROUP,
  queryScopedTabs,
  queryScopedGroups,
  getGroup,
  collapseGroup,
  ungroupTabs,
  moveTab
} from "./chrome-api.js";

/**
 * Tabs an action should operate on: those in scope (a window, or all normal
 * windows), minus pinned tabs when skipPinnedTabs is set.
 * @returns {Promise<chrome.tabs.Tab[]>}
 */
export async function getTargetTabs(options, windowId) {
  const tabs = await queryScopedTabs(options.activeWindowOnly, windowId);
  return tabs.filter((tab) => !(options.skipPinnedTabs && tab.pinned));
}

/**
 * Ungroup tabs sitting in a managed group they no longer belong to (e.g. a tab
 * that navigated away, or was manually dragged in). Tabs matching no rule are
 * moved to the end of their window so they visibly leave the old group; tabs
 * matching a different rule are left for the grouping pass to relocate.
 *
 * @returns {Promise<{ ungrouped: number, failed: number, failedTabMoves: number, failedGroupUpdates: number }>}
 */
export async function ungroupStaleTabs(options, windowId, signal) {
  const tabs = await getTargetTabs(options, windowId);
  const byTitle = ruleByTitleMap(options.rules);

  const result = { ungrouped: 0, failed: 0, failedTabMoves: 0, failedGroupUpdates: 0 };
  const groupIds = [...new Set(tabs.filter((t) => t.groupId !== NO_GROUP).map((t) => t.groupId))];
  if (groupIds.length === 0) {
    return result;
  }

  const groupsById = new Map();
  for (const groupId of groupIds) {
    signal?.throwIfAborted();
    const group = await getGroup(groupId);
    if (group) {
      groupsById.set(groupId, group);
    }
  }

  const collapsed = new Set();
  for (const tab of tabs) {
    const group = groupsById.get(tab.groupId);
    if (!group || !byTitle.has(normalizeGroupTitle(group.title))) {
      continue;
    }
    // Move tabs matching a different rule directly in the grouping pass.
    // Detaching them here could lose their old group if the move fails.
    if (classifyTab(tab, options.rules)) {
      continue;
    }
    if (group.collapsed) {
      collapsed.add(group.id);
    }
    if (!(await ungroupTabs(tab.id, signal))) {
      result.failed += 1;
      continue;
    }
    result.ungrouped += 1;
    if (!(await moveTab(tab.id, -1, signal))) {
      result.failedTabMoves += 1;
    }
  }

  // Some groups may disappear when their last tab leaves. Only restore
  // surviving groups if ungrouping actually changed the collapsed state.
  if (!options.collapseGroups) {
    for (const groupId of collapsed) {
      const group = await getGroup(groupId);
      if (group && !group.collapsed && !(await collapseGroup(groupId, signal))) {
        result.failedGroupUpdates += 1;
      }
    }
  }

  return result;
}

/**
 * Collapse all managed groups in scope.
 * @returns {Promise<{ collapsed: number, failed: number }>}
 */
export async function collapseManagedGroups(options, windowId, signal) {
  const groups = await queryScopedGroups(options.activeWindowOnly, windowId);
  const activeGroups = new Set();
  if (options.keepActiveGroupOpen) {
    const tabs = await queryScopedTabs(options.activeWindowOnly, windowId);
    for (const tab of tabs) {
      if (tab.active) activeGroups.add(tab.groupId);
    }
  }
  const ruleNames = new Set(options.rules.map((rule) => normalizeGroupTitle(rule.name)));
  const managed = groups.filter((group) => ruleNames.has(normalizeGroupTitle(group.title)));
  let failed = 0;
  let collapsed = 0;
  for (const group of managed) {
    if (activeGroups.has(group.id)) continue;
    if (group.collapsed || await collapseGroup(group.id, signal)) {
      collapsed++;
    } else {
      failed += 1;
    }
  }
  return { collapsed, failed };
}
