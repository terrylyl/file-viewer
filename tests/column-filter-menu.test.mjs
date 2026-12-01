import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const sources = ["shared/filters", "app/dialogs", "app/filtering", "app/column-filter-menu"]
  .map((name) => readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8"));

function node() {
  const classes = new Set();
  return {
    children: [],
    value: "",
    attributes: new Map(),
    style: {},
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value),
    },
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.append(child); },
    focus() { this.focused = true; },
    addEventListener() {},
    setAttribute(name, value) { this.attributes.set(name, value); },
    set innerHTML(_) { this.children = []; },
  };
}

function createMenu() {
  const elements = new Map();
  const els = new Proxy({}, { get(_target, key) {
    if (!elements.has(key)) elements.set(key, node());
    return elements.get(key);
  } });
  const anchor = node();
  anchor.getBoundingClientRect = () => ({ left: 880, top: 650, bottom: 680 });
  els.headerRow.querySelectorAll = () => [anchor];
  els.columnFilterPopover.offsetWidth = 390;
  els.columnFilterPopover.offsetHeight = 300;
  const state = {
    headers: ["Name", "Owner"],
    originalHeaders: ["Name", "Owner"],
    rows: [["alpha", "Jane"], ["alphabet", "Bo"], ["beta", "Jane"]],
    columnFilters: {},
    duplicateFilters: new Set(),
    columnValueCache: new Map(),
    columnValuePending: new Set(),
    columnValueTruncated: new Set(),
  };
  const context = vm.createContext({
    state,
    els,
    COLUMN_UNIQUE_WORKER_THRESHOLD: 10000,
    LAYOUT_QUERIES: { compact: "(max-width: 520px)" },
    window: { innerWidth: 1000, innerHeight: 800, matchMedia: () => ({ matches: true }) },
    document: { createElement: node },
    isCustomColumn: () => false,
    isLargeDataMode: () => false,
    canRunLargeExpensiveOperation: () => true,
    closeAddColumnPopover() {},
    closeConcatenateColumnPopover() {},
    recomputeView() {},
  });
  vm.runInContext(sources.join("\n\n"), context);
  return { menu: vm.runInContext("columnFilterMenu", context), context, state, els, anchor };
}

test("the menu owns its draft and only changes values shown by its search", () => {
  const { menu, context, state, els, anchor } = createMenu();
  menu.open(anchor, 0);
  assert.ok(els.columnFilterPopover.classList.contains("open"));
  assert.equal(anchor.attributes.get("aria-expanded"), "true");
  assert.equal(els.columnFilterPopover.style.left, "602px");
  assert.equal(els.columnFilterPopover.style.top, "344px");
  assert.equal(Reflect.set(menu, "columnIndex", 1), false);
  assert.equal(vm.runInContext("typeof activeColumnIndex", context), "undefined");

  menu.search("alph");
  assert.deepEqual(els.columnFilterValues.children.map((label) => label.children[1].textContent), ["alpha", "alphabet"]);
  menu.setVisibleValues(false);
  assert.deepEqual([...state.columnFilters[0].values], ["alpha", "alphabet"]);
  assert.equal(state.columnFilters[0].mode, "exclude");
  menu.clear();
  assert.equal(state.columnFilters[0], undefined);

  menu.close();
  assert.equal(menu.columnIndex, -1);
  assert.equal(anchor.attributes.get("aria-expanded"), "false");
  assert.ok(!els.columnFilterBackdrop.classList.contains("open"));
  menu.open(anchor, 1);
  assert.deepEqual(els.columnFilterValues.children.map((label) => label.children[1].textContent), ["Bo", "Jane"]);
});

test("the menu retains an empty condition draft and routes scan errors to the active column", () => {
  const { menu, state, els, anchor } = createMenu();
  menu.open(anchor, 0);
  els.columnConditionOperatorSelect.value = "number-gte";
  els.columnConditionValueInput.value = "9";
  menu.changeConditionOperator();
  assert.equal(state.columnFilters[0].condition.value, "9");

  els.columnConditionValueInput.value = "";
  menu.changeConditionValue();
  assert.equal(state.columnFilters[0], undefined);
  assert.equal(els.columnConditionOperatorSelect.value, "number-gte");
  assert.equal(els.columnConditionValueInput.value, "");
  menu.onValuesReply(0);
  assert.equal(els.columnConditionOperatorSelect.value, "number-gte");
  assert.equal(els.columnConditionValueInput.value, "");
  menu.onValuesReply(1, "wrong column");
  assert.doesNotMatch(els.columnFilterSummary.textContent, /wrong column/);
  menu.onValuesReply(0, "active column");
  assert.match(els.columnFilterSummary.textContent, /active column/);
  assert.deepEqual(els.columnFilterValues.children, []);
});

test("anchored popovers retain alignment and clamp to a narrow viewport", () => {
  const { context } = createMenu();
  const popover = node();
  popover.offsetWidth = 250;
  popover.offsetHeight = 220;
  context.window.innerWidth = 380;
  context.window.innerHeight = 300;
  context.placeAnchoredPopover(popover, { left: 230, right: 367, top: 240, bottom: 270 });
  assert.deepEqual(popover.style, { left: "122px", top: "72px" });
  context.placeAnchoredPopover(popover, { left: 80, right: 300, top: 20, bottom: 50 }, { alignEnd: true });
  assert.deepEqual(popover.style, { left: "50px", top: "56px" });
});
