import { extensionApi } from "./src/runtime.js";
import { getOptions, saveOptions } from "./src/options-store.js";
import { showShortcut } from "./src/ui.js";

const scopeActive = document.getElementById("scopeActiveBtn");
const scopeAll = document.getElementById("scopeAllBtn");
const badge = document.getElementById("dupeBadge");
const matchBar = document.getElementById("matchBar");
const pinned = document.getElementById("previewPinned");
const countsElement = document.getElementById("counts");
const dedupeButton = document.getElementById("dedupeButton");
const groupButton = document.getElementById("groupButton");
const optionsButton = document.getElementById("optionsButton");
const sortButton = document.getElementById("sortButton");
const statusElement = document.getElementById("status");
const summaryText = document.getElementById("summaryText");

const groupScope = document.getElementById("groupScope");
const dedupeScope = document.getElementById("dedupeScope");
let preview;

showShortcut(document.getElementById("shortcut"));

function setBusy(busy) {
  groupButton.disabled = scopeActive.disabled = scopeAll.disabled = busy || !preview;
  sortButton.disabled = busy;
  dedupeButton.disabled = busy || !preview?.duplicateCount;
}

function setStatus(message, tone = "success") {
  statusElement.textContent = message;
  statusElement.dataset.tone = tone;
}

// Chrome's MV3 service worker and Firefox's non-persistent event page can
// both be terminated between interactions. If the first sendMessage call
// fails with "Receiving end does not exist", wait briefly for it to start
// up and retry once before surfacing the error.
//
// windows.getCurrent() is called HERE, in the popup's own script context,
// where it reliably resolves to the window the popup is attached to. The
// background script has no window of its own, so it must not try to
// resolve "the current window" itself — that is what silently broke
// "Sort"/"Group tabs" when the background script guessed the wrong window.
// We resolve it once here and send it with every message instead.
let cachedWindowId = null;
async function getPopupWindowId() {
  if (cachedWindowId == null) {
    const win = await extensionApi.windows.getCurrent();
    cachedWindowId = win.id;
  }
  return cachedWindowId;
}

async function sendMessage(type, payload) {
  const windowId = await getPopupWindowId();
  const fullPayload = { ...(payload || {}), windowId };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await extensionApi.runtime.sendMessage({ type, payload: fullPayload });
      if (!response || !response.ok) {
        throw new Error(response?.error ?? "Extension action failed.");
      }
      return response.result;
    } catch (err) {
      const isColdStart =
        attempt === 0 &&
        typeof err.message === "string" &&
        err.message.includes("Receiving end does not exist");
      if (isColdStart) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw err;
    }
  }
}

function count(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

async function refreshPreview() {
  preview = await sendMessage("getPreviewTabs");
  const { activeWindowOnly, windowCount, matched, total, groupCount, duplicateCount, skippedPinned } = preview;
  scopeActive.setAttribute("aria-pressed", String(activeWindowOnly));
  scopeAll.setAttribute("aria-pressed", String(!activeWindowOnly));
  scopeAll.textContent = `All windows (${windowCount})`;
  groupScope.textContent = `${count(matched, "tab")} → ${count(groupCount, "group")} · Auto-sort ${preview.sortAfterGrouping ? "on" : "off"}`;
  const scope = preview.closeDuplicateScope === "activeWindow" ? "This window" : "All windows";
  dedupeScope.textContent = scope;
  document.getElementById("dedupeLabel").textContent = duplicateCount ? "Close duplicates" : "No duplicates";
  badge.textContent = String(duplicateCount);
  badge.hidden = !duplicateCount;
  summaryText.textContent = `${matched} / ${count(total, "tab")} matched`;
  pinned.textContent = skippedPinned ? `${skippedPinned} pinned skipped` : "";
  matchBar.max = total || 1;
  matchBar.value = matched;
  countsElement.replaceChildren();
  for (const item of preview.counts) {
    const row = document.createElement("div");
    row.className = item.unmatched ? "count-row unmatched" : "count-row";
    const dot = document.createElement("span");
    dot.className = "dot";
    if (!item.unmatched) dot.dataset.color = item.color;
    const name = document.createElement("span");
    name.className = "truncate";
    name.textContent = item.unmatched ? "Ungrouped" : item.name;
    name.title = item.unmatched ? "No matching rule" : item.name;
    const number = document.createElement("span");
    number.className = "number";
    number.textContent = String(item.count);
    row.append(dot, name, number);
    countsElement.append(row);
  }
}

const failureTypes = [
  ["failed", "close", "tab"],
  ["failedUngroup", "ungroup", "tab"],
  ["failedGroupTabs", "group", "tab"],
  ["failedMerge", "merge", "group"],
  ["failedTabMoves", "move", "tab"],
  ["failedGroupMoves", "move", "group"],
  ["failedGroupUpdates", "update", "group"]
];

function showResult(type, result) {
  const messages = [];
  if (type === "closeDuplicateTabs") {
    messages.push(`Closed ${count(result.closed, "duplicate tab")}.`);
  } else {
    if (type === "groupTabs") {
      messages.push(`Grouped ${count(result.tabs, "tab")} into ${count(result.groups, "group")}.`);
      if (result.ungrouped) messages.push(`Ungrouped ${count(result.ungrouped, "stale tab")}.`);
    }
    if (result.mergedGroups) messages.push(`Merged ${count(result.mergedGroups, "duplicate group")}.`);
    if (type === "sortTabs" || result.moved || result.groupsMoved) {
      messages.push(`Moved ${count(result.moved, "tab")} and ${count(result.groupsMoved, "group")}.`);
    }
  }
  const failures = failureTypes
    .filter(([key]) => result[key] > 0)
    .map(([key, verb, noun]) => `Failed to ${verb} ${count(result[key], noun)}.`);
  if (!failures.length) {
    if (type === "sortTabs" && !result.moved && !result.groupsMoved && !result.mergedGroups) {
      return setStatus("Already sorted.");
    }
    if (type === "closeDuplicateTabs" && !result.closed) return setStatus("No duplicate tabs to close.");
    if (type === "groupTabs" && !result.tabs) messages[0] = "No tabs matched.";
  }
  setStatus([...messages, ...failures].join(" "), failures.length ? "warning" : "success");
}

// Refresh after every operation, including a scope mismatch or partial failure.
async function run(operation) {
  setBusy(true);
  setStatus("");
  try {
    if (operation) await operation();
  } catch (error) {
    setStatus(error.message || String(error), "error");
  }
  try {
    await refreshPreview();
  } catch (error) {
    preview = null;
    setStatus(`${statusElement.textContent} Preview unavailable. ${error.message}`, "error");
  } finally {
    setBusy(false);
  }
}

function runAction(type, payload) {
  return run(async () => showResult(type, await sendMessage(type, payload)));
}

function changeScope(activeWindowOnly) {
  if (activeWindowOnly === preview.activeWindowOnly) return;
  run(async () => {
    const options = await getOptions();
    await saveOptions({ ...options, activeWindowOnly });
  });
}

scopeActive.addEventListener("click", () => changeScope(true));
scopeAll.addEventListener("click", () => changeScope(false));
groupButton.addEventListener("click", () => runAction("groupTabs", { expectedActiveWindowOnly: preview.activeWindowOnly }));
sortButton.addEventListener("click", () => runAction("sortTabs", { activeWindowOnly: true }));
dedupeButton.addEventListener("click", () => runAction("closeDuplicateTabs", {
  expectedScope: preview.closeDuplicateScope,
  expectedCount: preview.duplicateCount
}));
optionsButton.addEventListener("click", () => extensionApi.runtime.openOptionsPage());

run();
