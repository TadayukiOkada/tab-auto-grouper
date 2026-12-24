// Comparators for the sort step, selectable via options.tabSortMethod. Used
// both to order ungrouped tabs and to order tabs within each group.

import { tabSortKey } from "./classifier.js";
import { getTabUrl, urlSortParts } from "./url-utils.js";

// Compute each expensive key once per tab for this sort pass.
function cachedKey(getKey) {
  const cache = new WeakMap();
  return (tab) => {
    if (!cache.has(tab)) {
      cache.set(tab, getKey(tab));
    }
    return cache.get(tab);
  };
}

/**
 * Build a comparator for chrome.tabs.Tab objects for the given sort method.
 * @param {Array<object>} rules
 * @param {"default"|"url"|"recency"|"title"} method
 * @returns {(a: chrome.tabs.Tab, b: chrome.tabs.Tab) => number}
 */
export function getTabComparator(rules, method) {
  switch (method) {
    case "url": {
      // Compare fields separately so punctuation in a serialized key
      // can't affect ordering. The apex has an empty subdomain.
      const partsFor = cachedKey((tab) => urlSortParts(getTabUrl(tab)));
      return (a, b) => {
        const [aDomain, aSub, aPath] = partsFor(a);
        const [bDomain, bSub, bPath] = partsFor(b);
        return aDomain.localeCompare(bDomain) || aSub.localeCompare(bSub) || aPath.localeCompare(bPath);
      };
    }
    case "recency":
      // Most recently accessed first. Tabs without a lastAccessed timestamp
      // (older Chrome versions) sort as if never accessed.
      return (a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
    case "title":
      return (a, b) => (a.title || "").toLowerCase().localeCompare((b.title || "").toLowerCase());
    case "default":
    default: {
      const keyFor = cachedKey((tab) => tabSortKey(tab, rules));
      return (a, b) => keyFor(a).localeCompare(keyFor(b));
    }
  }
}
