# Tab Auto Grouper

Group open tabs by domain, URL text, or page title in Chrome and Firefox. Preview the matches, sort tabs within groups, and check how many duplicates would close. The extension runs on demand and processes tab URLs and titles locally.

[Chrome Web Store](https://chromewebstore.google.com/detail/tab-auto-grouper/amnbnlelmccdpdfgbnhpnecnecibcfeg) · [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/tab-auto-grouper/) · [Privacy policy](https://tadayukiokada.github.io/tab-auto-grouper/privacy.html) · [Load from source](#load-from-source)

## Get started

1. Install the extension from your browser’s store and open **Tab Auto Grouper** from the toolbar.
2. Choose **This window** or **All windows**. Check the colored rows to see which tabs match your rules. The preview shows counts, including any unmatched tabs.
3. Select **Group tabs** or press `Alt+Shift+G`. Grouping reuses matching group names in each window and merges groups with duplicate names.

![The 0.2.0 popup in light and dark mode, comparing one window with all windows](docs/images/grouping-preview.png)

**Check the scope before closing duplicates.** Grouping and duplicate removal both default to all normal windows. Changing **Group in** affects only grouping and its automatic sort. To limit duplicate removal, open **Settings → Duplicate Tabs → Window scope**.

## Popup actions

The **Group in** switch saves the grouping scope immediately. The popup lists matches in rule order, with each rule's color, a match percentage bar, and a separate ungrouped row. The group count includes a separate group for each window where a rule matches.

- **Group tabs** groups matching tabs and reuses existing groups with matching names.
- **Sort tabs** always works in the current window. It arranges the groups and sorts the tabs inside each group as well as ungrouped tabs.
- **Close duplicates** displays its own window scope and the number of tabs that would close. If that count grows or the scope changes before the action starts, the popup refreshes so you can review it first.

To change the grouping shortcut, open `chrome://extensions/shortcuts` in Chrome or `about:addons` → gear icon → **Manage Extension Shortcuts** in Firefox.

Groups are collapsed by default after grouping. Pinned tabs are skipped by default because the browser keeps pinned tabs outside normal tab groups.

## Options

Use **Save settings** or Ctrl+S (Cmd+S on Mac) to apply your edits. If a rule is invalid, the editor opens the affected rule. An unsaved change indicator stays visible at the bottom of the page.

### Grouping

- **Window scope** controls grouping, automatic sorting and the popup preview. It defaults to all normal windows.
- **Collapse groups after grouping** can collapse all managed groups, leave each window's active group open, or preserve the current state. Settings and backups from older versions keep their previous behavior.
- **Leave pinned tabs untouched** protects pinned tabs during grouping and duplicate removal. When disabled, grouping a matching pinned tab can unpin it.

### Sorting

- **Sort automatically after grouping** applies your tab order every time you group tabs.
- **Group position** packs groups after pinned tabs on the left (default) or at the right end. Manually created groups without a matching rule follow the rule-based groups in alphabetical order.
- **Tab order** applies within groups and to ungrouped tabs. Choose rule priority → domain → title (default), domain → subdomain → path, most recently used first, or alphabetical title. URL sorting puts the main domain before its subdomains and recognizes common multi-part suffixes such as `co.jp` and `co.uk`.

### Duplicate Tabs

- **Window scope** can be all windows (default) or the active window only, independently of grouping.
- **URL matching rule** can ignore fragments (default), require an exact URL or ignore both the query and fragment.

Protected pinned tabs are always kept. Otherwise, active tabs take priority, with ties favoring the window that started the action. The extension compares private and regular tabs separately and respects separate cookie stores when the browser supplies their IDs. The two non-exact modes ignore a leading `www.` as well.

## Grouping Rules

Start with eight built-in rules for Email, Social Media, Video & Streaming, Shopping, News, Docs & Productivity, Dev & Coding, and AI Tools. Try entering `https://docs.github.com` in **Test a rule**. With the default rules, the result is **Dev & Coding**.

![Searching for github.com and testing a URL in the rule editor](docs/images/rule-tester.png)

Search by rule name or match conditions. Select a rule to edit it, use the arrows to change its priority, or undo a deletion before saving. **Test a rule** checks a URL and optional page title against all current rules, including unsaved edits and rules hidden by search. It does not load the URL.

Numbered rules are evaluated from top to bottom. Separate multiple values in a field with commas. To match a literal comma, type `\,`. For a literal backslash, type `\\`. For example, `a\,b, c` matches either `a,b` or `c`.

- **Name** — the tab group title (must be unique).
- **Color** — one of `grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`.
- **Domains** — comma-separated. Matches the exact domain and its subdomains (`github.com` matches `docs.github.com`). Match patterns such as `*://*.github.com/*` are accepted. Put paths and queries in **URL contains**.
- **URL contains** — comma-separated substrings matched against the encoded and decoded URL, so a keyword like `日本` matches its percent-encoded form.
- **Title keywords** — comma-separated substrings matched against the tab title (case-insensitive). Latin keywords match whole words only (`IRA` does not match `Iran`); Japanese/CJK keywords match as plain substrings.

### Catch-all group

At the top of **Grouping Rules**, **Catch-all · Group all other tabs** (off by default) adds an optional catch-all group for web (`http`/`https`) tabs that don't match any rule (non-web tabs such as `chrome://` or `about:` are skipped). When enabled, you can set its name (default `Others`) and color. When sorting, the catch-all group is placed after all other rule-based groups (before any manually created groups).

## Backup

Settings are stored in local extension storage (not sync storage) so larger rule sets are not constrained by sync's small per-item quota. Use `Export JSON` on the options page to move settings between browsers/profiles/machines, and `Import JSON` to restore them. A bare JSON array replaces only the rules and preserves the other saved settings. Import validates the file and asks for confirmation before replacing settings. Unsaved edits are discarded on confirmation.

## Load from source

This Manifest V3 extension uses plain JavaScript modules. No bundler or dependency installation is required.

**Chrome**

1. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose the repository root, or the extracted Chrome release ZIP.

**Firefox 140+**

1. Run `./build-firefox.sh` from the repository root. The script copies the extension into `firefox-build/` with the Firefox manifest. Skip this step if you extracted the Firefox release ZIP.
2. Open `about:debugging#/runtime/this-firefox` and choose **Load Temporary Add-on…**.
3. Select `firefox-build/manifest.json` or the `manifest.json` in the extracted Firefox package.

Firefox unloads temporary add-ons on restart. After editing the source, rerun `./build-firefox.sh` and reload the extension. If you have [web-ext](https://github.com/mozilla/web-ext) installed, `web-ext run --source-dir=firefox-build` launches Firefox and watches the copied files for changes.

## Project structure

The extension logic is split into focused ES modules under `src/`:

- `runtime.js` — resolves the WebExtension API namespace (`browser` on Firefox, `chrome` on Chrome) so the rest of the codebase doesn't have to.
- `constants.js` — default rules, default options, and enum/quota constants (data only).
- `logger.js` — debug-flag-gated logging.
- `url-utils.js` — URL, hostname, and domain-pattern helpers (pure functions).
- `ui.js` and `ui.css` — shared shortcut display and styles for both pages.
- `rule-editor.js` — rule cards, search, live matching and undo.
- `rule-fields.js` — converts between editor text and lists of match terms.
- `validation.js` — rule/type validation and small type guards.
- `options-store.js` — reading, normalizing, validating, and persisting settings.
- `classifier.js` — matching a tab to a rule and building the default sort key.
- `tab-sort.js` — comparators for the selectable tab sort methods (default, URL, recency, title).
- `chrome-api.js` — a thin, defensive wrapper over the tabs/tabGroups/windows WebExtensions APIs (works on both Chrome and Firefox via `runtime.js`).
- `groups.js` — finding, merging, packing, and internally sorting tab groups.
- `reconcile.js` — target-tab selection, stale-tab ungrouping, and collapsing.
- `actions.js` — the top-level actions (`groupTabs`, `sortTabs`, `closeDuplicateTabs`, `getPreviewTabs`).

`shared.js` is a thin barrel that re-exports the public API for callers that want a single import surface — `options.js` uses it. `background.js` and `popup.js` import directly from the specific `src/` modules they need instead.

All actions receive an explicit `windowId` (resolved by the popup, which has a real associated window, or supplied by the `commands` listener for the keyboard shortcut) rather than calling `windows.getCurrent()` from the background script, which cannot reliably resolve the active window there.

`manifest.firefox.json` is Firefox's own manifest (Chrome and Firefox can't share one — see [Load from source](#load-from-source)); `build-firefox.sh` assembles it with a copy of the shared source into the gitignored `firefox-build/` folder that Firefox actually loads.

## Tests

Run `node --test tests/unit.test.mjs` with Node.js (tested on 22.22.1). The tests use the built-in Node test runner and a mock browser API. No package installation is needed.

## Debugging

Diagnostic logging is off by default. To turn it on, open the extension's background console (Chrome: "Service worker" link on `chrome://extensions`; Firefox: "Inspect" on `about:debugging#/runtime/this-firefox`) and run:

```js
TabAutoGrouper.setDebug(true)
```

The choice is persisted in local extension storage. Set it back to `false` to silence the logs. Errors are always logged regardless of this flag.
