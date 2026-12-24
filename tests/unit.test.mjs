import test from "node:test";
import assert from "node:assert/strict";

// Set up a mutable chrome mock before importing modules that bind extensionApi.
const mockState = {
  storage: {},
  windows: [],
  tabs: [],
  groups: new Map(),
  calls: [],
  failBatchRemove: false,
  failRemoveTabIds: new Set()
};

function resetMockState() {
  mockState.storage = {};
  mockState.windows = [];
  mockState.tabs = [];
  mockState.groups = new Map();
  mockState.calls = [];
  mockState.failBatchRemove = false;
  mockState.failRemoveTabIds = new Set();
}

globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        return key in mockState.storage ? { [key]: mockState.storage[key] } : {};
      },
      async set(obj) {
        Object.assign(mockState.storage, obj);
      }
    },
    sync: {
      async get() {
        return {};
      },
      async remove() {}
    }
  },
  windows: {
    async getAll({ windowTypes }) {
      return mockState.windows.filter((window) => windowTypes.includes(window.type));
    },
    async get(id) {
      return mockState.windows.find((w) => w.id === id) ?? null;
    }
  },
  tabs: {
    async query(filter = {}) {
      return mockState.tabs.filter((t) => {
        if (filter.windowId != null && t.windowId !== filter.windowId) return false;
        if (filter.groupId != null && t.groupId !== filter.groupId) return false;
        return true;
      });
    },
    async remove(ids) {
      const list = Array.isArray(ids) ? ids : [ids];
      mockState.calls.push({ api: "tabs.remove", ids: list });
      if (list.length > 1 && mockState.failBatchRemove) {
        throw new Error("Batch remove failed");
      }
      for (const id of list) {
        if (mockState.failRemoveTabIds.has(id)) {
          throw new Error(`No tab with id: ${id}`);
        }
      }
      mockState.tabs = mockState.tabs.filter((t) => !list.includes(t.id));
    },
    async ungroup(ids) {
      const list = Array.isArray(ids) ? ids : [ids];
      mockState.calls.push({ api: "tabs.ungroup", ids: list });
      for (const tab of mockState.tabs) {
        if (list.includes(tab.id)) {
          tab.groupId = -1;
        }
      }
    },
    async move(tabId, props) {
      mockState.calls.push({ api: "tabs.move", tabId, props });
    }
  },
  tabGroups: {
    TAB_GROUP_ID_NONE: -1,
    async query(filter = {}) {
      return [...mockState.groups.values()].filter(
        (g) => filter.windowId == null || g.windowId === filter.windowId
      );
    },
    async get(groupId) {
      const group = mockState.groups.get(groupId);
      if (!group) {
        throw new Error(`No group with id: ${groupId}`);
      }
      return { ...group };
    },
    async update(groupId, props) {
      mockState.calls.push({ api: "tabGroups.update", groupId, props });
      const group = mockState.groups.get(groupId);
      if (!group) {
        throw new Error(`No group with id: ${groupId}`);
      }
      Object.assign(group, props);
      return group;
    }
  }
};

const {
  normalizeHost,
  normalizeDomainPattern,
  domainPatternHasPath,
  domainMatches,
  registrableDomain,
  urlSortParts,
  urlSortKey
} = await import("../src/url-utils.js");
const { validateRule, ValidationError } = await import("../src/validation.js");
const { classifyTab } = await import("../src/classifier.js");
const { getTabComparator } = await import("../src/tab-sort.js");
const { ungroupStaleTabs } = await import("../src/reconcile.js");
const { closeDuplicateTabs, sortTabs, groupTabs, getPreviewTabs } = await import("../src/actions.js");
const { importOptions, saveOptions, getOptions } = await import("../src/options-store.js");
const { STORAGE_KEY, DEFAULT_OPTIONS } = await import("../src/constants.js");

test("normalizeDomainPattern handles wildcard/www order, dots, and invalid inputs", () => {
  assert.equal(normalizeDomainPattern("*.www.github.com"), "github.com");
  assert.equal(normalizeDomainPattern("www.*.github.com"), "github.com");
  assert.equal(normalizeDomainPattern("*://*.github.com/*"), "github.com");
  assert.equal(normalizeDomainPattern("https://*.github.com/*"), "github.com");
  assert.equal(normalizeDomainPattern(".github.com"), "github.com");
  assert.equal(normalizeDomainPattern("github.com."), "github.com");
  assert.equal(normalizeDomainPattern("https://"), "");
  assert.equal(normalizeDomainPattern("*"), "");
  assert.equal(normalizeDomainPattern("*://*/*"), "");
  assert.equal(normalizeHost("www.github.com."), "github.com");
  assert.equal(domainMatches("www.github.com.", "*.www.github.com"), true);
  assert.equal(domainMatches("docs.github.com", ".github.com"), true);
});

test("domainPatternHasPath and validateRule reject paths and empty domains while allowing match patterns", () => {
  assert.equal(domainPatternHasPath("github.com"), false);
  assert.equal(domainPatternHasPath("https://github.com/"), false);
  assert.equal(domainPatternHasPath("*://*.github.com/*"), false);
  assert.equal(domainPatternHasPath("github.com/org/repo"), true);
  assert.equal(domainPatternHasPath("https://github.com/pulls"), true);
  assert.equal(domainPatternHasPath("github.com?tab=1"), true);

  assert.doesNotThrow(() =>
    validateRule({ name: "Dev", domains: ["github.com", "*://*.gitlab.com/*", "https://example.com/"] }, 0)
  );
  assert.throws(
    () => validateRule({ name: "BadEmpty", domains: ["https://"] }, 0),
    (err) => err instanceof ValidationError && err.message.includes("invalid domain")
  );
  assert.throws(
    () => validateRule({ name: "BadPath", domains: ["github.com/org/repo"] }, 0),
    (err) => err instanceof ValidationError && err.message.includes("URL contains")
  );
});

test("registrableDomain and url sort handle multi-part TLDs and place apex domains before subdomains", () => {
  assert.equal(registrableDomain("docs.example.co.jp"), "example.co.jp");
  assert.equal(registrableDomain("example.co.jp"), "example.co.jp");
  assert.equal(registrableDomain("news.yahoo.co.jp"), "yahoo.co.jp");
  assert.equal(registrableDomain("www.bbc.co.uk"), "bbc.co.uk");
  assert.equal(registrableDomain("192.168.1.10"), "192.168.1.10");

  assert.deepEqual(urlSortParts("https://example.com/a"), ["example.com", "", "/a"]);
  assert.deepEqual(urlSortParts("https://docs.example.com/a"), ["example.com", "docs", "/a"]);
  assert.equal(urlSortKey("https://example.com/a"), "example.com||/a");

  const tabs = [
    { url: "https://mail.example.com/inbox" },
    { url: "https://docs.example.com/guide" },
    { url: "https://example.com/home" },
    { url: "https://news.yahoo.co.jp/top" },
    { url: "https://docs.example.co.jp/api" },
    { url: "https://example.co.jp/" }
  ];
  const sorted = [...tabs].sort(getTabComparator([], "url")).map((t) => t.url);
  assert.deepEqual(sorted, [
    "https://example.co.jp/",
    "https://docs.example.co.jp/api",
    "https://example.com/home",
    "https://docs.example.com/guide",
    "https://mail.example.com/inbox",
    "https://news.yahoo.co.jp/top"
  ]);
});

test("classifyTab matches decoded non-ASCII urlIncludes and guards empty needles", () => {
  const rules = [
    { name: "EmptyNeedle", domains: [], urlIncludes: ["", "   "], titleKeywords: [] },
    { name: "WikiJP", domains: [], urlIncludes: ["日本"], titleKeywords: [] },
    { name: "Encoded", domains: [], urlIncludes: ["%e6%9d%b1%e4%ba%ac"], titleKeywords: [] }
  ];

  assert.equal(
    classifyTab({ url: "https://example.com/other", title: "Other" }, rules),
    null
  );
  assert.equal(
    classifyTab({ url: "https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC", title: "Japan" }, rules)?.name,
    "WikiJP"
  );
  assert.equal(
    classifyTab({ url: "https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC", title: "Tokyo" }, rules)?.name,
    "Encoded"
  );
  // Malformed percent encoding should not throw.
  assert.equal(
    classifyTab({ url: "https://example.com/%ZZ", title: "BadPct" }, rules),
    null
  );
});

test("ungroupStaleTabs restores collapsed state when collapseGroups is false", async () => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.groups.set(10, { id: 10, windowId: 1, title: "Dev", collapsed: true });
  mockState.groups.set(20, { id: 20, windowId: 1, title: "News", collapsed: false });
  mockState.tabs = [
    { id: 101, windowId: 1, index: 0, groupId: 10, pinned: false, url: "https://github.com/a", title: "GH" },
    { id: 102, windowId: 1, index: 1, groupId: 10, pinned: false, url: "https://unrelated.example/", title: "Stale1" },
    { id: 201, windowId: 1, index: 2, groupId: 20, pinned: false, url: "https://unrelated.example/2", title: "Stale2" }
  ];

  const options = {
    ...DEFAULT_OPTIONS,
    activeWindowOnly: true,
    collapseGroups: false,
    rules: [
      { name: "Dev", color: "cyan", domains: ["github.com"], urlIncludes: [], titleKeywords: [] },
      { name: "News", color: "yellow", domains: ["bbc.com"], urlIncludes: [], titleKeywords: [] }
    ]
  };

  const res = await ungroupStaleTabs(options, 1);
  assert.deepEqual(res, { ungrouped: 2, failed: 0, failedTabMoves: 0, failedGroupUpdates: 0 });
  // Group 10 was collapsed before, so it must be restored to collapsed: true.
  assert.equal(mockState.groups.get(10).collapsed, true);
  // Group 20 was already expanded, so updateGroup should not have been called for it.
  const group20Updates = mockState.calls.filter((c) => c.api === "tabGroups.update" && c.groupId === 20);
  assert.equal(group20Updates.length, 0);
});

test("closeDuplicateTabs keeps the focused window's active tab across windows", async () => {
  resetMockState();
  mockState.windows = [
    { id: 1, type: "normal" },
    { id: 2, type: "normal" }
  ];
  mockState.tabs = [
    { id: 10, windowId: 1, index: 0, active: true, pinned: false, url: "https://example.com/doc" },
    { id: 20, windowId: 2, index: 0, active: true, pinned: false, url: "https://example.com/doc" }
  ];
  mockState.storage[STORAGE_KEY] = {
    ...DEFAULT_OPTIONS,
    closeDuplicateScope: "allWindows",
    skipPinnedTabs: true
  };

  // Caller is in window 2: tab 20 (focused active) must be kept, tab 10 (background active) closed.
  const result = await closeDuplicateTabs(2);
  assert.deepEqual(result, { closed: 1, failed: 0 });
  assert.deepEqual(
    mockState.tabs.map((t) => t.id),
    [20]
  );
});

test("closeDuplicateTabs falls back to per-tab removal and reports accurate closed/failed counts", async (t) => {
  t.mock.method(console, "error", () => {});
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.tabs = [
    { id: 1, windowId: 1, index: 0, active: true, pinned: false, url: "https://example.com/a" },
    { id: 2, windowId: 1, index: 1, active: false, pinned: false, url: "https://example.com/a" },
    { id: 3, windowId: 1, index: 2, active: false, pinned: false, url: "https://example.com/a" }
  ];
  mockState.storage[STORAGE_KEY] = {
    ...DEFAULT_OPTIONS,
    closeDuplicateScope: "activeWindow",
    skipPinnedTabs: true
  };
  mockState.failBatchRemove = true;
  mockState.failRemoveTabIds.add(2);

  const result = await closeDuplicateTabs(1);
  assert.deepEqual(result, { closed: 1, failed: 1 });
  // Tab 1 kept, tab 3 closed individually, tab 2 failed cleanly.
  assert.deepEqual(
    mockState.tabs.map((t) => t.id),
    [1, 2]
  );
});

test("reject malformed hosts without broadening a rule to another host", () => {
  for (const domain of ["bad host", "user@example.com", "example.com:bad", "a..b", "example.*", "example.com\\path"]) {
    assert.throws(() => validateRule({ name: "Bad", domains: [domain] }, 0), ValidationError, domain);
  }
  assert.equal(domainMatches("xn--r8jz45g.jp", "例え.jp"), true);
  assert.equal(domainMatches("[::1]", "http://[::1]:8080/"), true);
});

test("bare array import keeps saved behavior and duplicate options, full backup replaces them", async () => {
  resetMockState();
  const original = await saveOptions({
    ...DEFAULT_OPTIONS, activeWindowOnly: true, groupPosition: "right",
    duplicateMatch: "exact", closeDuplicateScope: "activeWindow"
  });
  const rules = [{ name: "Work", domains: ["example.org"] }];
  const saved = await importOptions(rules, (prompt) => {
    assert.deepEqual(prompt, { rulesOnly: true, ruleCount: 1 });
    return true;
  });
  assert.equal(saved.rules[0].name, "Work");
  assert.deepEqual(mockState.storage[STORAGE_KEY], { ...original, rules: saved.rules });
  const full = await importOptions({ ...DEFAULT_OPTIONS, rules }, ({ rulesOnly }) => !rulesOnly);
  assert.equal(full.groupPosition, DEFAULT_OPTIONS.groupPosition);
  assert.equal(full.duplicateMatch, DEFAULT_OPTIONS.duplicateMatch);
});

test("cancelled or invalid imports leave storage untouched and validation precedes confirmation", async () => {
  resetMockState();
  const original = await saveOptions(DEFAULT_OPTIONS);
  assert.equal(await importOptions([], async () => false), null);
  for (const data of [null, {}, [{ name: "Bad", domains: ["a.com/path"] }], { rules: [], skipPinnedTabs: 1 }]) {
    await assert.rejects(importOptions(data, () => assert.fail("unexpected confirmation")), ValidationError);
  }
  assert.deepEqual(mockState.storage[STORAGE_KEY], original);
});

test("a partial batch failure never retries closed, navigated, newly pinned or out-of-scope tabs", async (t) => {
  resetMockState();
  t.mock.method(console, "error", () => {});
  mockState.storage[STORAGE_KEY] = { closeDuplicateScope: "activeWindow" };
  mockState.windows = [{ id: 1, type: "normal" }, { id: 2, type: "normal" }];
  mockState.tabs = Array.from({ length: 6 }, (_, index) => ({
    id: index + 1, index, windowId: 1, active: index === 0, pinned: false, url: "https://example.com/"
  }));
  const remove = globalThis.chrome.tabs.remove;
  t.mock.method(globalThis.chrome.tabs, "remove", async (ids) => {
    if (ids.length === 1) return remove(ids);
    await remove([2]);
    mockState.tabs.find((tab) => tab.id === 3).url = "https://example.com/other";
    mockState.tabs.find((tab) => tab.id === 4).pinned = true;
    mockState.tabs.find((tab) => tab.id === 5).windowId = 2;
    throw new Error("Partial failure");
  });
  assert.deepEqual(await closeDuplicateTabs(1), { closed: 2, failed: 3 });
  assert.deepEqual(mockState.calls.map((call) => call.ids), [[2], [6]]);
  assert.deepEqual(mockState.tabs.map((tab) => tab.id), [1, 3, 4, 5]);
});

test("retry stops if the tab that would have been kept is gone", async (t) => {
  resetMockState();
  t.mock.method(console, "error", () => {});
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.tabs = [1, 2].map((id) => ({ id, index: id - 1, windowId: 1, url: "https://example.com/" }));
  const remove = t.mock.method(globalThis.chrome.tabs, "remove", async () => {
    mockState.tabs.shift();
    throw new Error("Concurrent change");
  });
  assert.deepEqual(await closeDuplicateTabs(1), { closed: 0, failed: 1 });
  assert.equal(remove.mock.callCount(), 1);
  assert.equal(mockState.tabs[0].id, 2);
});

test("dedupe respects protected pins, private windows, cookie stores, exact hosts and trailing dots", async () => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }, { id: 2, type: "normal" }];
  const url = "https://example.com/";
  mockState.tabs = [
    { pinned: true }, { pinned: true }, { active: true }, { windowId: 2, incognito: true },
    { cookieStoreId: "firefox-container-1" }, { url: "https://example.com./" }, { url: "https://www.example.com/" }
  ].map((props, index) => ({ id: index + 1, index, active: false, pinned: false, windowId: 1, url, ...props }));
  mockState.storage[STORAGE_KEY] = { duplicateMatch: "exact" };
  assert.deepEqual(await closeDuplicateTabs(1), { closed: 1, failed: 0 });
  assert.deepEqual(mockState.calls[0].ids, [3]);
  mockState.storage[STORAGE_KEY] = { duplicateMatch: "withoutHash" };
  assert.deepEqual(await closeDuplicateTabs(1), { closed: 1, failed: 0 });
  assert.deepEqual(mockState.calls[1].ids, [7]);
});

test("ungroupStaleTabs restores a group expanded by the browser and skips a deleted group", async (t) => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }];
  for (const id of [10, 20]) {
    mockState.groups.set(id, { id, windowId: 1, title: "Work", collapsed: true });
  }
  mockState.tabs = [10, 20, 10].map((groupId, index) => ({
    id: index + 1, windowId: 1, index, groupId, url: index === 2 ? "https://work.test" : "https://other.test"
  }));
  const ungroup = globalThis.chrome.tabs.ungroup;
  t.mock.method(globalThis.chrome.tabs, "ungroup", async (ids) => {
    await ungroup(ids);
    mockState.groups.get(10).collapsed = false;
    mockState.groups.delete(20);
  });
  await ungroupStaleTabs({ collapseGroups: false, rules: [{ name: "Work", domains: ["work.test"] }] }, 1);
  assert.deepEqual(mockState.calls.filter((call) => call.api === "tabGroups.update"), [
    { api: "tabGroups.update", groupId: 10, props: { collapsed: true } }
  ]);
});

test("right-side sort starts after pins and skips ungrouped moves when packing fails", async (t) => {
  resetMockState();
  t.mock.method(console, "error", () => {});
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.storage[STORAGE_KEY] = { groupPosition: "right", tabSortMethod: "title" };
  mockState.groups.set(10, { id: 10, windowId: 1, title: "Manual" });
  mockState.tabs = ["Pinned", "Z", "A", "Grouped"].map((title, index) => ({
    id: index + 1, windowId: 1, index, title, pinned: index === 0, groupId: index === 3 ? 10 : -1
  }));
  const result = await sortTabs({ windowId: 1 });
  assert.equal(result.moved, 1);
  assert.deepEqual(mockState.calls, [{ api: "tabs.move", tabId: 3, props: { index: 1 } }]);
  mockState.calls = [];
  mockState.tabs[2].index = 3;
  mockState.tabs[3].index = 2;
  globalThis.chrome.tabGroups.move = async () => { throw new Error("Move failed"); };
  try {
    const failed = await sortTabs({ windowId: 1 });
    assert.equal(failed.failedGroupMoves, 1);
    assert.equal(failed.moved, 0);
    assert.deepEqual(mockState.calls, []);
  } finally {
    delete globalThis.chrome.tabGroups.move;
  }
});

test("a timed-out action cannot close tabs after the queue moves on", async (t) => {
  resetMockState();
  t.mock.method(console, "error", () => {});
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.tabs = [1, 2].map((id) => ({ id, windowId: 1, index: id - 1, url: "https://example.com/" }));
  let listener;
  chrome.runtime = { onMessage: { addListener(fn) { listener = fn; } } };
  chrome.commands = { onCommand: { addListener() {} } };
  t.after(() => {
    delete chrome.runtime;
    delete chrome.commands;
    delete globalThis.TabAutoGrouper;
  });
  await import("../background.js");
  let expire, release;
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms !== 120_000) return setTimer(fn, ms, ...args);
    expire = fn;
  });
  const query = chrome.tabs.query;
  t.mock.method(chrome.tabs, "query", () => new Promise((resolve) => {
    release = () => resolve(mockState.tabs);
  }), { times: 1 });
  const run = (type) => new Promise((resolve) => listener({ type, payload: { windowId: 1 } }, {}, resolve));
  const pending = run("closeDuplicateTabs");
  await new Promise(setImmediate);
  assert.equal(typeof release, "function");
  expire();
  assert.deepEqual(await pending, { ok: false, error: "Action timed out" });
  assert.equal((await run("getPreviewTabs")).ok, true);
  release();
  await new Promise(setImmediate);
  assert.equal((await query()).length, 2);
  assert.deepEqual(mockState.calls, []);
});

test("failed migration write retains the legacy duplicate scope and match mode", async (t) => {
  resetMockState();
  const settings = { closeDuplicateScope: "activeWindow", duplicateMatch: "exact" };
  t.mock.method(chrome.storage.sync, "get", async () => ({ [STORAGE_KEY]: settings }));
  t.mock.method(chrome.storage.local, "set", async () => { throw new Error("Storage full"); });
  mockState.windows = [{ id: 1, type: "normal" }, { id: 2, type: "normal" }];
  mockState.tabs = [
    { id: 1, windowId: 1, url: "https://example.org/#1" },
    { id: 2, windowId: 1, url: "https://example.org/#2" },
    { id: 3, windowId: 2, url: "https://example.org/#1" }
  ];
  assert.deepEqual(await closeDuplicateTabs(1), { closed: 0, failed: 0 });
  assert.equal((await getOptions()).closeDuplicateScope, "activeWindow");
  assert.equal((await getOptions()).duplicateMatch, "exact");
});

test("failed grouping retries preserve the original manual group", async (t) => {
  resetMockState();
  t.mock.method(console, "error", () => {});
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.groups.set(10, { id: 10, windowId: 1, title: "Manual" });
  mockState.tabs = [{ id: 1, windowId: 1, groupId: 10, index: 0, url: "https://github.com/" }];
  let attempts = 0;
  chrome.tabs.group = async () => { attempts++; throw new Error("Grouping failed"); };
  t.after(() => { delete chrome.tabs.group; });
  const result = await groupTabs(1);
  assert.equal(attempts, 3);
  assert.equal(mockState.tabs[0].groupId, 10);
  assert.equal(result.failedGroupTabs, 1);
  assert.equal(result.tabs, 0);
  assert.equal(result.groups, 0);
});

test("aborting a retry stops further grouping and ungrouping requests", async (t) => {
  resetMockState();
  const controller = new AbortController();
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.tabs = [{ id: 1, windowId: 1, groupId: -1, index: 0, url: "https://github.com/" }];
  let attempts = 0;
  chrome.tabs.group = async () => {
    attempts++;
    controller.abort(new Error("Timed out"));
    throw new Error("Busy");
  };
  t.after(() => { delete chrome.tabs.group; });
  await assert.rejects(groupTabs(1, controller.signal), /Timed out/);
  assert.equal(attempts, 1);
  assert.deepEqual(mockState.calls, []);
});

test("grouping reads one settings snapshot and reports update and move failures", async (t) => {
  resetMockState();
  t.mock.method(console, "error", () => {});
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.storage[STORAGE_KEY] = { collapseGroups: false, tabSortMethod: "title" };
  mockState.groups.set(10, { id: 10, windowId: 1, title: "Dev & Coding" });
  mockState.tabs = ["Z", "A", "D", "C"].map((title, index) => ({
    id: index + 1, windowId: 1, index, title, groupId: index < 2 ? 10 : -1,
    url: index < 2 ? "https://github.com" : "https://elsewhere.test"
  }));
  const reads = t.mock.method(chrome.storage.local, "get");
  t.mock.method(chrome.tabGroups, "update", async () => { throw new Error("Update failed"); });
  t.mock.method(chrome.tabs, "move", async () => { throw new Error("Move failed"); });
  const result = await groupTabs(1);
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(result.groups, 1);
  assert.equal(result.tabs, 2);
  assert.equal(result.failedGroupUpdates, 1);
  assert.equal(result.failedTabMoves, 2);
  assert.equal(result.moved, 0);
});

test("preview includes both scopes even without tabs, and a changed scope blocks closing", async () => {
  resetMockState();
  mockState.storage[STORAGE_KEY] = { activeWindowOnly: false, closeDuplicateScope: "activeWindow" };
  const preview = await getPreviewTabs(1);
  assert.equal(preview.activeWindowOnly, false);
  assert.equal(preview.closeDuplicateScope, "activeWindow");
  mockState.windows = [{ id: 1, type: "normal" }, { id: 2, type: "normal" }];
  mockState.tabs = [1, 2].map((id) => ({ id, windowId: id, url: "https://example.org" }));
  mockState.storage[STORAGE_KEY] = { activeWindowOnly: true, closeDuplicateScope: "allWindows" };
  await assert.rejects(closeDuplicateTabs(1, undefined, preview.closeDuplicateScope), /scope changed/);
  await assert.rejects(groupTabs(1, undefined, preview.activeWindowOnly), /scope changed/);
  assert.deepEqual(mockState.calls, []);
});

test("editor lists round-trip literal commas and backslashes", async () => {
  const { joinList, parseList } = await import("../src/rule-fields.js");
  const values = ["a,b", "normal", "東京, 日本", "C:\\Users", "\\,", "end\\"];
  assert.deepEqual(parseList(joinList(values)), values);
  assert.deepEqual(parseList("first, second,,\n third, "), ["first", "second", "third"]);
  assert.deepEqual(parseList("a\\,b, c"), ["a,b", "c"]);
});

test("default sorting preserves priority beyond 999 rules, with unmatched tabs last", () => {
  const rules = Array.from({length: 1001}, (_, i) => ({ name: String(i), domains: [`site${i}.test`] }));
  const tabs = [1001, 1000, 999, 9].map((id) => ({ id, url: `https://site${id}.test/` }));
  assert.deepEqual(tabs.sort(getTabComparator(rules, "default")).map((t) => t.id), [9, 999, 1000, 1001]);
});

test("a tab moved to another window is not grouped on retry", async (t) => {
  resetMockState();
  const { createGroup } = await import("../src/chrome-api.js");
  mockState.tabs = [{ id: 5, windowId: 1, groupId: 10 }];
  let attempts = 0;
  chrome.tabs.group = async () => {
    attempts++;
    mockState.tabs[0].windowId = 2;
    throw new Error("Tab moved");
  };
  t.after(() => { delete chrome.tabs.group; });
  assert.equal(await createGroup(1, [5]), null);
  assert.equal(attempts, 1);
  assert.deepEqual(mockState.calls, []);
});

test("a timed-out sort does not issue another move after an in-flight move resolves", async (t) => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.storage[STORAGE_KEY] = { tabSortMethod: "title" };
  mockState.tabs = ["C", "B", "A"].map((title, index) => ({
    id: index + 1, index, windowId: 1, groupId: -1, title
  }));
  const controller = new AbortController();
  const moves = t.mock.method(chrome.tabs, "move", async () => {
    controller.abort(new Error("Timed out"));
  });
  await assert.rejects(sortTabs({ windowId: 1, signal: controller.signal }), /Timed out/);
  assert.equal(moves.mock.callCount(), 1);
});

test("a stranded tab matching another rule stays grouped until the transfer succeeds", async () => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.groups.set(10, { id: 10, windowId: 1, title: "News", collapsed: true });
  mockState.tabs = [{ id: 1, windowId: 1, index: 0, groupId: 10, url: "https://github.com/" }];
  const result = await ungroupStaleTabs(DEFAULT_OPTIONS, 1);
  assert.equal(result.ungrouped, 0);
  assert.deepEqual(mockState.calls, []);
  assert.equal(mockState.tabs[0].groupId, 10);
});

test("preview uses rule priority, colors and per-window groups, separate from dedupe scope", async () => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }, { id: 2, type: "normal" }, { id: 3, type: "popup" }];
  mockState.storage[STORAGE_KEY] = {
    rules: [
      { name: "Z", color: "red", domains: ["z.test"] },
      { name: "A", color: "green", domains: ["a.test"] }
    ],
    closeDuplicateScope: "activeWindow", sortAfterGrouping: false
  };
  mockState.tabs = [
    { id: 1, windowId: 1, url: "https://a.test" },
    { id: 2, windowId: 1, url: "https://z.test" },
    { id: 3, windowId: 2, url: "https://z.test" },
    { id: 4, windowId: 2, url: "about:blank" },
    { id: 5, windowId: 2, url: "https://a.test", pinned: true },
    { id: 6, windowId: 3, url: "https://a.test" }
  ];
  const preview = await getPreviewTabs(1);
  assert.equal(preview.groupCount, 3);
  assert.equal(preview.windowCount, 2);
  assert.equal(preview.skippedPinned, 1);
  assert.equal(preview.duplicateCount, 0);
  assert.equal(preview.sortAfterGrouping, false);
  assert.deepEqual(preview.counts, [
    { name: "Z", color: "red", count: 2, index: 0 },
    { name: "A", color: "green", count: 1, index: 1 },
    { name: "Ungrouped", count: 1, unmatched: true }
  ]);
  Object.assign(mockState.storage[STORAGE_KEY], { activeWindowOnly: true, closeDuplicateScope: "allWindows" });
  const active = await getPreviewTabs(1);
  assert.equal(active.total, 2);
  assert.equal(active.duplicateCount, 2);
  assert.deepEqual(mockState.calls, []);
  assert.equal((await closeDuplicateTabs(1)).closed, active.duplicateCount);
});

test("a growing duplicate count requires another click", async () => {
  resetMockState();
  mockState.windows = [{ id: 1, type: "normal" }];
  mockState.tabs = [1, 2, 3].map((id) => ({ id, windowId: 1, url: "https://example.com/" }));
  await assert.rejects(closeDuplicateTabs(1, undefined, "allWindows", 1), /More duplicates/);
  assert.deepEqual(mockState.calls, []);
  assert.deepEqual(await closeDuplicateTabs(1, undefined, "allWindows", 2), { closed: 2, failed: 0 });
});

test("old collapse preferences and new except-active mode round-trip through backups", async () => {
  resetMockState();
  for (const collapseGroups of [true, false]) {
    const saved = await importOptions({ schemaVersion: 2, rules: [], collapseGroups }, () => true);
    assert.equal(saved.collapseGroups, collapseGroups);
    assert.equal(saved.keepActiveGroupOpen, false);
    assert.equal(saved.schemaVersion, 3);
  }
  await saveOptions({ rules: [], collapseGroups: true, keepActiveGroupOpen: true });
  assert.equal((await importOptions([], () => true)).keepActiveGroupOpen, true);
  await assert.rejects(saveOptions({ rules: [], keepActiveGroupOpen: "yes" }), ValidationError);
});

test("except-active mode protects the active group in each window", async () => {
  resetMockState();
  const { collapseManagedGroups } = await import("../src/reconcile.js");
  mockState.windows = [{ id: 1, type: "normal" }, { id: 2, type: "normal" }];
  for (const [id, windowId, active] of [[10, 1, true], [20, 1, false], [30, 2, true], [40, 2, false]]) {
    mockState.groups.set(id, { id, windowId, title: id === 40 ? "Manual" : "News", collapsed: false });
    mockState.tabs.push({ id, windowId, groupId: id, active });
  }
  const result = await collapseManagedGroups({ ...DEFAULT_OPTIONS, keepActiveGroupOpen: true }, 1);
  assert.deepEqual(result, { collapsed: 1, failed: 0 });
  assert.deepEqual(mockState.calls.map((call) => call.groupId), [20]);
});

test("settings validation identifies the invalid row including a catch-all with a duplicate name", async () => {
  const valid = { name: "News", domains: ["news.test"] };
  for (const second of [{ name: "Invalid", domains: ["bad host"] }, { name: "NEWS", catchAll: true }]) {
    await assert.rejects(saveOptions({ rules: [valid, second] }), (error) => error.ruleIndex === 1);
  }
});
