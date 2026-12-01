import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const app = ["shared/issues", "app/state", "app/row-store", "app/visible-rows", "app/view-query", "app/columns", "app/dataset"]
  .map((name) => readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8")).join("\n\n");

function createWorkspace() {
  const context = vm.createContext({
    document: {
      getElementById: () => ({ style: {}, classList: { remove() {}, toggle() {}, contains: () => false }, appendChild() {} }),
      createElement: () => ({}),
    },
    window: { matchMedia: () => ({ matches: false }) },
    columnFilterMenu: { close() {} },
    getDatasetRecoveryKey: (file) => file?.name || "",
    formatBytes: String,
  });
  vm.runInContext(app, context);
  for (const name of [
    "setMobileToolsExpanded", "clearAllColumnFilters", "invalidateColumnValueCache", "invalidateColumnProfileCache",
    "clearSelectionToSelected", "normalizeSelectionForCurrentView", "updateSearchColumns", "renderColumnPopover",
    "renderColumnOverview", "renderFilteredRowStats", "renderGrid", "renderDetail", "checkForRecoveryDraft",
    "updateClipboardImportButton", "setProgress",
  ]) context[name] = () => {};
  return { context, ...vm.runInContext("({ state, els, visibleRows })", context) };
}

test("an empty sheet replaces the old visible rows and selection without waiting for a worker", () => {
  const { context, state, els, visibleRows } = createWorkspace();
  state.headers = ["Old"];
  state.rows = [["first"], ["second"]];
  visibleRows.replace([1, 0], false);
  state.selected = { rowIndex: 1, columnIndex: 0 };
  let terminated = false;
  state.queryWorker = { terminate() { terminated = true; } };
  context.setDataset({ headers: ["Empty sheet"], rows: [] });
  assert.equal(visibleRows.length, 0);
  assert.equal(state.selected, null);
  assert.equal(els.rightStatus.textContent, "0 / 0 行 · 1 列");
  assert.ok(terminated);
  assert.ok(els.exportMenuButton.disabled);
});
