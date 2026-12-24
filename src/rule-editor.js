import { GROUP_COLORS } from "./constants.js";
import { classifyTab } from "./classifier.js";
import { parseUrl } from "./url-utils.js";
import { joinList, parseList } from "./rule-fields.js";

const list = document.getElementById("rulesContainer");
const search = document.getElementById("ruleSearch");
const add = document.getElementById("addRuleButton");
const toggleAll = document.getElementById("toggleAll");
const undoBar = document.getElementById("undoBar");
const undoButton = document.getElementById("undoButton");
const catchAll = document.getElementById("catchAllEnabled");
const catchName = document.getElementById("catchAllName");
const catchColors = document.getElementById("catchAllColor");
const testerUrl = document.getElementById("testerUrl");
const testerTitle = document.getElementById("testerTitle");
const testerResult = document.getElementById("testerResult");

// DOM order is priority order. Only create the heavier editing controls on
// first expansion. Moving or undoing a row keeps its fields and open state.
const drafts = new WeakMap();
const removed = [];
let nextId = 0;

function swatches(container, selected, name) {
  container.replaceChildren();
  for (const color of GROUP_COLORS) {
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    input.dataset.color = color;
    input.value = color;
    input.title = color;
    input.setAttribute("aria-label", color);
    input.checked = color === selected;
    container.append(input);
  }
}

function updateSummary(card) {
  const rule = drafts.get(card);
  const name = rule.name || "Untitled rule";
  card.dataset.color = rule.color;
  card.querySelector(".rule-title").textContent = name;
  const criteria = rule.domains.length ? rule.domains : [...rule.urlIncludes, ...rule.titleKeywords];
  const summary = criteria.slice(0, 3).join(", ") + (criteria.length > 3 ? ` +${criteria.length - 3}` : "");
  card.querySelector(".rule-summary").textContent = summary || "No conditions yet";
  card.querySelector(".move-up").setAttribute("aria-label", `Move ${name} up`);
  card.querySelector(".move-down").setAttribute("aria-label", `Move ${name} down`);
  card.querySelector(".delete").setAttribute("aria-label", `Delete ${name}`);
}

function expand(card, open) {
  const panel = card.querySelector(".fields");
  if (open && !panel.childElementCount) {
    const rule = drafts.get(card);
    panel.append(document.getElementById("fieldsTemplate").content.cloneNode(true));
    for (const input of panel.querySelectorAll("[data-field]")) {
      const key = input.dataset.field;
      input.value = key === "name" ? rule.name : joinList(rule[key]);
    }
    swatches(panel.querySelector(".swatches"), rule.color, panel.id + "-color");
  }
  card.querySelector(".disclosure").setAttribute("aria-expanded", String(open));
  panel.hidden = !open;
}

function makeCard(rule) {
  const card = document.getElementById("ruleTemplate").content.firstElementChild.cloneNode(true);
  drafts.set(card, { ...rule });
  const panel = card.querySelector(".fields");
  panel.id = `rule-fields-${nextId++}`;
  card.querySelector(".disclosure").setAttribute("aria-controls", panel.id);
  updateSummary(card);
  return card;
}

function updateToggle() {
  const collapsed = list.querySelector('.rule-card:not([hidden]) .disclosure[aria-expanded="false"]');
  toggleAll.textContent = collapsed ? "Expand all" : "Collapse all";
  toggleAll.disabled = !list.querySelector(".rule-card:not([hidden])");
}

function filter() {
  const query = search.value.toLowerCase().trim();
  let visible = 0;
  for (const card of list.children) {
    const rule = drafts.get(card);
    card.hidden = !!query && ![rule.name, ...rule.domains, ...rule.urlIncludes, ...rule.titleKeywords]
      .some((value) => value.toLowerCase().includes(query));
    if (!card.hidden) visible++;
  }
  const empty = document.getElementById("emptyRules");
  empty.hidden = visible > 0;
  empty.textContent = query ? "No rules match your search." : "Add a rule to start grouping tabs.";
  document.getElementById("ruleCount").textContent = query ? `${visible} / ${list.childElementCount}` : list.childElementCount;
  updateToggle();
}

function updateUndo() {
  const last = removed.at(-1);
  undoBar.hidden = !last;
  document.getElementById("undoMessage").textContent = last
    ? `Deleted “${drafts.get(last.card).name || "Untitled rule"}”` : "";
}

export function clearUndo() {
  removed.length = 0;
  updateUndo();
}

function refreshOrder() {
  search.value = "";
  Array.from(list.children).forEach((card, index) => {
    card.querySelector(".rank").textContent = `#${index + 1}`;
    card.querySelector(".move-up").disabled = index === 0;
    card.querySelector(".move-down").disabled = index === list.childElementCount - 1;
  });
  filter();
  updateUndo();
}

function changedOrder() {
  refreshOrder();
  list.dispatchEvent(new Event("input", { bubbles: true }));
}

list.addEventListener("input", ({ target }) => {
  const card = target.closest(".rule-card");
  if (!card) return;
  const rule = drafts.get(card);
  const key = target.dataset.field;
  if (target.type === "radio") rule.color = target.value;
  else rule[key] = key === "name" ? target.value.trim() : parseList(target.value);
  updateSummary(card);
});

list.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const card = button.closest(".rule-card");
  if (button.matches(".disclosure")) {
    expand(card, button.getAttribute("aria-expanded") !== "true");
    updateToggle();
    return;
  }
  if (button.matches(".delete")) {
    removed.push({ card, index: Array.from(list.children).indexOf(card) });
    card.remove();
    changedOrder();
    undoButton.focus();
    return;
  }
  const up = button.matches(".move-up");
  if (up) card.previousElementSibling.before(card);
  else card.nextElementSibling.after(card);
  changedOrder();
  (button.disabled ? card.querySelector(".disclosure") : button).focus();
});

undoButton.addEventListener("click", () => {
  const { card, index } = removed.pop();
  list.insertBefore(card, list.children[index] ?? null);
  changedOrder();
  card.querySelector(".disclosure").focus();
});

add.addEventListener("click", () => {
  const card = makeCard({ name: "", color: "grey", domains: [], urlIncludes: [], titleKeywords: [] });
  list.append(card);
  expand(card, true);
  changedOrder();
  card.querySelector(".rule-name-input").focus();
  card.scrollIntoView({ block: "nearest" });
});

toggleAll.addEventListener("click", () => {
  const open = !!list.querySelector('.rule-card:not([hidden]) .disclosure[aria-expanded="false"]');
  for (const card of list.children) {
    if (!card.hidden) expand(card, open);
  }
  updateToggle();
});
search.addEventListener("input", filter);

function updateCatchAll() {
  document.getElementById("catchAllFields").hidden = !catchAll.checked;
}
catchAll.addEventListener("input", updateCatchAll);

export function renderRules(rules) {
  const fallback = rules.find((rule) => rule.catchAll);
  catchAll.checked = !!fallback;
  catchName.value = fallback?.name || "";
  swatches(catchColors, fallback?.color || "grey", "catch-color");
  updateCatchAll();
  clearUndo();
  clearRuleError();
  list.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const rule of rules) {
    if (!rule.catchAll) fragment.append(makeCard(rule));
  }
  list.append(fragment);
  refreshOrder();
  updateTester();
}

export function readRules() {
  const rules = Array.from(list.children, (card) => drafts.get(card));
  // Catch-all is displayed first, but is always the last stored rule.
  if (catchAll.checked) {
    rules.push({
      name: catchName.value.trim() || "Others",
      color: catchColors.querySelector(":checked").value,
      catchAll: true, domains: [], urlIncludes: [], titleKeywords: []
    });
  }
  return rules;
}

export function updateTester() {
  const input = testerUrl.value.trim();
  delete testerResult.dataset.color;
  testerResult.textContent = "";
  if (!input) return;
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : "https://" + input;
  if (!parseUrl(url)) {
    testerResult.textContent = "Enter a web URL";
    return;
  }
  const rule = classifyTab({ url, title: testerTitle.value }, readRules());
  if (rule) testerResult.dataset.color = rule.color;
  testerResult.textContent = rule ? rule.name || "Untitled rule" : "No match";
}

export function clearRuleError() {
  document.querySelector("#rulesSection .invalid")?.classList.remove("invalid");
}

export function showRuleError(index) {
  if (!Number.isInteger(index)) return;
  search.value = "";
  filter();
  const card = list.children[index];
  if (card) {
    expand(card, true);
    updateToggle();
  }
  const target = card || document.getElementById("catchAllBox");
  target.classList.add("invalid");
  (card?.querySelector(".rule-name-input") || catchName).focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
}
