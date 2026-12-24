import {
  DEFAULT_OPTIONS, STORAGE_KEY, getOptions, saveOptions, importOptions, resetOptions, validateRules
} from "./shared.js";
import { extensionApi } from "./src/runtime.js";
import { showShortcut } from "./src/ui.js";
import {
  renderRules, readRules, updateTester, clearRuleError, showRuleError, clearUndo
} from "./src/rule-editor.js";

const byId = (id) => document.getElementById(id);
const settings = byId("settings");
const saveButton = byId("saveButton");
const scope = byId("activeWindowOnly");
const collapse = byId("collapseGroups");
const match = byId("duplicateMatch");
const status = byId("status");
const dirtyState = byId("dirtyState");
const importFile = byId("importFile");
let baseline;
let dirty = false;
let busy = true;

showShortcut(byId("shortcut"));
if (navigator.platform.includes("Mac")) byId("saveHint").textContent = "⌘ + S";

function setStatus(message, tone = "success") {
  status.dataset.tone = tone;
  status.textContent = message;
}

function updateHint() {
  byId("matchHint").textContent = {
    withoutHash: "Treat /page#top and /page#end as the same URL. Ignore a leading www.",
    exact: "Keep differences such as /page#top, /page#end and /page?id=2.",
    withoutHashOrQuery: "Treat /page?id=1 and /page?id=2 as the same page. Ignore fragments and a leading www."
  }[match.value];
}

function collectOptions() {
  return {
    schemaVersion: DEFAULT_OPTIONS.schemaVersion,
    activeWindowOnly: scope.value === "activeWindow",
    collapseGroups: collapse.value !== "none",
    keepActiveGroupOpen: collapse.value === "exceptActive",
    closeDuplicateScope: byId("closeDuplicateScope").value,
    duplicateMatch: match.value,
    groupPosition: settings.querySelector("[name=position]:checked").value,
    rules: readRules(),
    skipPinnedTabs: byId("skipPinnedTabs").checked,
    sortAfterGrouping: byId("sortAfterGrouping").checked,
    tabSortMethod: byId("tabSortMethod").value
  };
}

function updateDirty() {
  dirty = JSON.stringify(collectOptions()) !== baseline;
  dirtyState.classList.toggle("dirty", dirty);
  dirtyState.textContent = dirty ? "Unsaved changes" : "All changes saved";
  saveButton.disabled = busy || !dirty;
}

function renderOptions(options) {
  scope.value = options.activeWindowOnly ? "activeWindow" : "allWindows";
  collapse.value = !options.collapseGroups ? "none" : options.keepActiveGroupOpen ? "exceptActive" : "all";
  byId("closeDuplicateScope").value = options.closeDuplicateScope;
  match.value = options.duplicateMatch;
  settings.querySelector(`[name=position][value="${options.groupPosition}"]`).checked = true;
  byId("skipPinnedTabs").checked = options.skipPinnedTabs;
  byId("sortAfterGrouping").checked = options.sortAfterGrouping;
  byId("tabSortMethod").value = options.tabSortMethod;
  renderRules(options.rules);
  updateHint();
  baseline = JSON.stringify(collectOptions());
  updateDirty();
}

function setBusy(value) {
  busy = value;
  settings.inert = value;
  saveButton.disabled = value || !dirty;
}

settings.addEventListener("input", (event) => {
  if (event.target.id === "ruleSearch" || event.target === importFile) return;
  updateTester();
  if (event.target.matches("#testerUrl, #testerTitle")) return;
  if (event.target === match) updateHint();
  clearRuleError();
  setStatus("");
  updateDirty();
});

// A scope change in the popup should not discard in-progress rule edits.
extensionApi.storage.onChanged?.addListener((changes, area) => {
  const value = changes[STORAGE_KEY]?.newValue?.activeWindowOnly;
  if (busy || area !== "local" || typeof value !== "boolean") return;
  const saved = JSON.parse(baseline);
  if ((scope.value === "activeWindow") === saved.activeWindowOnly) {
    scope.value = value ? "activeWindow" : "allWindows";
  }
  saved.activeWindowOnly = value;
  baseline = JSON.stringify(saved);
  updateDirty();
});

window.addEventListener("beforeunload", (event) => {
  if (!dirty) return;
  event.preventDefault();
  event.returnValue = true;
});

function reportError(error) {
  setStatus(error.message || String(error), "error");
  showRuleError(error.ruleIndex);
}

async function save() {
  if (busy || !dirty) return;
  const options = collectOptions();
  setBusy(true);
  try {
    await saveOptions(options);
    baseline = JSON.stringify(options);
    clearUndo();
    clearRuleError();
    setStatus("");
    updateDirty();
  } catch (error) {
    // Re-enable the editor before focusing the invalid rule.
    setBusy(false);
    reportError(error);
    return;
  }
  setBusy(false);
}

saveButton.addEventListener("click", save);
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    save();
  }
});

byId("resetButton").addEventListener("click", async () => {
  if (!confirm("Reset all rules and settings to their defaults? Unsaved edits will be lost.")) return;
  setBusy(true);
  try {
    renderOptions(await resetOptions());
    setStatus("Defaults restored.");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    setBusy(false);
  }
});

byId("exportButton").addEventListener("click", () => {
  try {
    const options = collectOptions();
    validateRules(options.rules);
    const blob = new Blob([JSON.stringify(options, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `tab-auto-grouper-settings-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Firefox needs time to start the download before we release the URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("Exported.");
  } catch (error) {
    reportError(error);
  }
});

byId("importButton").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", async () => {
  const file = importFile.files[0];
  importFile.value = "";
  if (!file) return;
  setBusy(true);
  try {
    const parsed = JSON.parse(await file.text());
    const saved = await importOptions(parsed, ({ rulesOnly, ruleCount }) => {
      const count = `${ruleCount} rule${ruleCount === 1 ? "" : "s"}`;
      const message = rulesOnly
        ? `Import ${count}? This replaces your rules and keeps other saved settings.`
        : `Import settings (${count})? This replaces all your rules and settings.`;
      return confirm(message + " Unsaved edits will be lost.");
    });
    if (saved) {
      renderOptions(saved);
      setStatus(`Imported ${saved.rules.length} rule${saved.rules.length === 1 ? "" : "s"}.`);
    }
  } catch (error) {
    setStatus(`Import failed. ${error.message}`, "error");
  } finally {
    setBusy(false);
  }
});

getOptions().then((options) => {
  renderOptions(options);
  setBusy(false);
}).catch((error) => {
  dirtyState.textContent = "Could not load settings";
  setStatus(error.message, "error");
});
