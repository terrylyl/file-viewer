function selectCell(rowIndex, columnIndex) {
  if (!setFocusedCell(rowIndex, columnIndex)) return;
  clearSelectionToSelected();
  ensureCellVisible(rowIndex, columnIndex);
  renderGrid();
  renderDetail();
  prefetchLargeCell(rowIndex, columnIndex);
}

function getSelectedValue() {
  if (!state.selected) return "";
  return getDataCellValue(state.selected.rowIndex, state.selected.columnIndex) ?? "";
}

function isEditingSelectedCell() {
  const edit = state.cellEdit;
  const selected = state.selected;
  return Boolean(
    edit &&
      selected &&
      edit.rowIndex === selected.rowIndex &&
      edit.columnIndex === selected.columnIndex,
  );
}

function hasPendingCellEditChange() {
  const edit = state.cellEdit;
  if (!edit) return false;
  const currentValue = String(getDataCellValue(edit.rowIndex, edit.columnIndex) ?? "");
  return String(edit.value ?? "") !== currentValue;
}

function syncCellEditControls(hasSelection, isEditing) {
  els.detailSearchInput.disabled = isEditing;
  els.copyCellButton.disabled = !hasSelection || isEditing;
  els.openModalButton.disabled = !hasSelection || isEditing;
  els.editCellButton.disabled = !hasSelection || isEditing;
  els.highlightMenuButton.disabled = !hasSelection || isEditing;
  if (els.highlightMenuButton.disabled) closeHighlightMenu();
  els.highlightYellowOption.disabled = !hasSelection || isEditing;
  els.highlightBlueOption.disabled = !hasSelection || isEditing;
  els.highlightPinkOption.disabled = !hasSelection || isEditing;
  els.clearHighlightOption.disabled = !hasSelection || isEditing;
  els.editCellButton.hidden = isEditing;
  els.saveCellEditButton.hidden = !isEditing;
  els.cancelCellEditButton.hidden = !isEditing;
  els.saveCellEditButton.disabled = !isEditing;
}

function renderCellEditor() {
  const edit = state.cellEdit;
  els.detailContent.innerHTML = "";
  applyCellMetaStyle(els.detailContent, null);
  const textarea = document.createElement("textarea");
  textarea.id = "cellEditTextarea";
  textarea.className = "detail-edit-textarea";
  textarea.value = edit?.value ?? "";
  textarea.addEventListener("input", () => {
    if (state.cellEdit) state.cellEdit.value = textarea.value;
    els.detailStatus.textContent = `${textarea.value.length.toLocaleString()} 字符 · 编辑中`;
    scheduleRecoveryDraftSave();
  });
  textarea.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      saveCellEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelCellEdit();
    }
  });
  els.detailContent.appendChild(textarea);
  requestAnimationFrame(() => textarea.focus());
}

function beginCellEdit() {
  if (!state.selected) return;
  if (isLargeDataMode() && !getDataRow(state.selected.rowIndex)) {
    els.leftStatus.textContent = "正在读取单元格内容…";
    prefetchLargeRows([state.selected.rowIndex]);
    return;
  }
  state.cellEdit = {
    rowIndex: state.selected.rowIndex,
    columnIndex: state.selected.columnIndex,
    value: getSelectedValue(),
  };
  state.detailVisibleChars = DETAIL_CHUNK;
  state.detailVisibleStart = 0;
  renderDetail();
}

function cancelCellEdit() {
  if (!state.cellEdit) return;
  state.cellEdit = null;
  scheduleRecoveryDraftSave();
  renderDetail();
}

async function readCellsForEdit(cells) {
  const loadToken = state.loadToken;
  const cellVersions = state.cellVersions;
  const versions = cells.map(({ rowIndex, columnIndex }) => getCellVersion(rowIndex, columnIndex));
  const values = [];
  for (const { rowIndex, columnIndex } of cells) {
    const value = isLargeDataMode()
      ? (await requestLargeCell(rowIndex, columnIndex))?.value
      : getDataCellValue(rowIndex, columnIndex);
    if (!isCurrentLoad(loadToken) || cellVersions !== state.cellVersions) return null;
    values.push(String(value ?? ""));
  }
  return cells.some((cell, index) => getCellVersion(cell.rowIndex, cell.columnIndex) !== versions[index])
    ? null
    : values;
}

function getCellDerivedOverride(rowIndex, columnIndex) {
  if (!getCustomColumnSources(state.customColumns.get(columnIndex)).length) return undefined;
  return state.editedCells.has(getCellKey(rowIndex, columnIndex));
}

function setCellValue(rowIndex, columnIndex, value, options = {}) {
  if (!Number.isInteger(rowIndex) || !Number.isInteger(columnIndex)) return false;
  const row = getDataRow(rowIndex);
  if ((!row && !isLargeDataMode()) || !hasDataRowIndex(rowIndex) || columnIndex < 0 || columnIndex >= state.headers.length) return false;
  const nextValue = String(value ?? "");
  // 批量预读可能淘汰缓存，写入和撤销历史共用预读时保留的真实原值。
  const currentValue = String(options.previousValue ?? getDataCellValue(rowIndex, columnIndex) ?? "");
  const previousDerivedOverride = getCellDerivedOverride(rowIndex, columnIndex);
  const nextDerivedOverride = previousDerivedOverride === undefined ? undefined : options.derivedOverride ?? true;
  if (currentValue === nextValue && (options.derivedOverride === undefined || previousDerivedOverride === nextDerivedOverride)) return false;
  const key = getCellKey(rowIndex, columnIndex);
  const originalValue = state.editedCells.has(key)
    ? getEditedCellOriginalValue(rowIndex, columnIndex)
    : currentValue;
  // 大文件模式下编辑值归 largeData.editedValues 所有，整行缓存只是可能存在的展示副本。
  if (row) row[columnIndex] = nextDerivedOverride === false
    ? evaluateCustomColumn(state.customColumns.get(columnIndex), rowIndex, (source) => row[source])
    : nextValue;
  if (isLargeDataMode()) syncLargePreviewAfterCellChange(rowIndex, columnIndex, nextValue, nextDerivedOverride === false);
  touchCellVersion(rowIndex, columnIndex);
  if (nextDerivedOverride === false) state.editedCells.delete(key);
  else if (nextDerivedOverride === true) state.editedCells.set(key, originalValue);
  else syncEditedCellTracking(rowIndex, columnIndex, originalValue, nextValue);
  if (state.cellMeta?.size) state.cellMeta.delete(`${rowIndex}:${columnIndex}`);
  if (options.invalidateCache !== false) {
    invalidateColumnValueCache(columnIndex);
    invalidateColumnProfileCache(columnIndex);
  }
  if (options.refreshIssues !== false) refreshIssuesAfterCellEdits(new Set([rowIndex]));
  if (options.recordHistory !== false) {
    pushEditHistory({
      type: "cell-value",
      rowIndex,
      columnIndex,
      previousValue: currentValue,
      nextValue,
      previousDerivedOverride,
      nextDerivedOverride,
    });
  }
  scheduleRecoveryDraftSave();
  return true;
}

function getEditedCellOriginalValue(rowIndex, columnIndex) {
  return state.editedCells.get(getCellKey(rowIndex, columnIndex));
}

function syncEditedCellTracking(rowIndex, columnIndex, originalValue, nextValue) {
  const key = getCellKey(rowIndex, columnIndex);
  if (String(nextValue ?? "") === String(originalValue ?? "")) {
    state.editedCells.delete(key);
  } else {
    state.editedCells.set(key, String(originalValue ?? ""));
  }
}

function refreshAfterCellValueBatchChange(changes) {
  if (!changes.length) {
    syncEditSummary();
    return;
  }
  const touchedRows = new Set();
  const touchedColumns = new Set();
  const changedColumnsByRow = new Map();
  const workerChanges = [...changes];
  const indexed = isLargeDataMode();
  const derivedCellsToRefresh = [];
  for (const change of changes) {
    touchedRows.add(change.rowIndex);
    touchedColumns.add(change.columnIndex);
    if (!state.customColumns.size) continue;
    if (!changedColumnsByRow.has(change.rowIndex)) changedColumnsByRow.set(change.rowIndex, new Set());
    changedColumnsByRow.get(change.rowIndex).add(change.columnIndex);
    if (indexed && getCellDerivedOverride(change.rowIndex, change.columnIndex) === false) derivedCellsToRefresh.push(change);
  }
  for (const [rowIndex, columns] of changedColumnsByRow) {
    for (const columnIndex of getDependentCustomColumns(state.customColumns, columns)) {
      if (getCellDerivedOverride(rowIndex, columnIndex)) continue;
      touchedColumns.add(columnIndex);
      if (!columns.has(columnIndex)) touchCellVersion(rowIndex, columnIndex);
      if (indexed) derivedCellsToRefresh.push({ rowIndex, columnIndex });
      else {
        const row = getDataRow(rowIndex);
        row[columnIndex] = evaluateCustomColumn(state.customColumns.get(columnIndex), rowIndex, (source) => row[source]);
        if (!columns.has(columnIndex)) workerChanges.push({ rowIndex, columnIndex });
      }
    }
  }
  if (derivedCellsToRefresh.length) invalidateLargeDerivedCells(derivedCellsToRefresh);
  for (const columnIndex of touchedColumns) {
    invalidateColumnValueCache(columnIndex);
    invalidateColumnProfileCache(columnIndex);
  }
  refreshIssuesAfterCellEdits(touchedRows);
  patchQueryWorkerCells(workerChanges);
  recomputeView();
  updateFileStats();
  renderDetail();
  renderModal();
  syncEditSummary();
  if (touchedColumns.has(columnFilterMenu.columnIndex)) columnFilterMenu.refresh();
  if (indexed && derivedCellsToRefresh.length) {
    if (state.selected) prefetchLargeCell(state.selected.rowIndex, state.selected.columnIndex);
    if (state.modalCell) prefetchLargeCell(state.modalCell.rowIndex, state.modalCell.columnIndex);
  }
}

function refreshAfterCellValueChange(rowIndex, columnIndex) {
  refreshAfterCellValueBatchChange([{ rowIndex, columnIndex }]);
}

function saveCellEdit() {
  if (!isEditingSelectedCell()) return;
  const { rowIndex, columnIndex, value } = state.cellEdit;
  const changed = setCellValue(rowIndex, columnIndex, value);
  state.cellEdit = null;
  if (changed) {
    refreshAfterCellValueChange(rowIndex, columnIndex);
    els.leftStatus.textContent = `已更新 R${rowIndex + 2}C${columnIndex + 1}`;
  } else {
    renderDetail();
    els.leftStatus.textContent = "单元格内容未变化";
  }
}

function focusOperationCell(rowIndex, columnIndex) {
  if (!hasDataRowIndex(rowIndex) || columnIndex < 0 || columnIndex >= state.headers.length) return;
  state.selected = { rowIndex, columnIndex };
  state.detailMode = "cell";
  clearSelectionToSelected();
}

function setManualHighlight(rowIndex, columnIndex, color, options = {}) {
  if (!Number.isInteger(rowIndex) || !Number.isInteger(columnIndex)) return false;
  if (!hasDataRowIndex(rowIndex) || columnIndex < 0 || columnIndex >= state.headers.length) return false;
  const nextColor = MANUAL_HIGHLIGHT_COLORS.has(color) ? color : "";
  const key = getCellKey(rowIndex, columnIndex);
  const previousColor = state.manualHighlights.get(key) || "";
  if (previousColor === nextColor) return false;
  if (nextColor) state.manualHighlights.set(key, nextColor);
  else state.manualHighlights.delete(key);
  if (options.recordHistory !== false) {
    pushEditHistory({
      type: "cell-highlight",
      rowIndex,
      columnIndex,
      previousColor,
      nextColor,
    });
  }
  renderGrid();
  renderDetail();
  syncEditSummary();
  return true;
}

// 这个菜单以前只靠 CSS `:hover` 显示。色块面板比"高亮"按钮宽、又挂在按钮下方，
// 斜着往色块移动时会穿过一块"按钮右边、面板上边"的死区：两个盒子都不在 hover 里，
// 面板立刻消失，鼠标移得越快越容易切到。改成和其它弹层一致的点击开合。
function closeHighlightMenu() {
  els.highlightMenu.classList.remove("open");
  els.highlightMenuButton.setAttribute("aria-expanded", "false");
}

function toggleHighlightMenu() {
  if (els.highlightMenuButton.disabled) return;
  const open = !els.highlightMenu.classList.contains("open");
  els.highlightMenu.classList.toggle("open", open);
  els.highlightMenuButton.setAttribute("aria-expanded", String(open));
  if (open) els.highlightYellowOption.focus();
}

function applySelectedHighlight(color) {
  closeHighlightMenu();
  if (!state.selected) return false;
  const { rowIndex, columnIndex } = state.selected;
  const changed = setManualHighlight(rowIndex, columnIndex, color);
  if (changed) {
    const label = color ? "已设置高亮" : "已清除高亮";
    els.leftStatus.textContent = `${label} R${rowIndex + 2}C${columnIndex + 1}`;
  }
  return changed;
}

function syncEditSummary() {
  els.editedCellCount.textContent = `已编辑 ${state.editedCells.size.toLocaleString()} 个 cell`;
  els.editedCellCount.classList.toggle("warning", state.editedCells.size > 0);
  els.undoLastActionButton.disabled = state.undoStack.length === 0;
  els.redoLastActionButton.disabled = state.redoStack.length === 0;
  syncPageLeaveGuard();
}

function pushEditHistory(entry) {
  state.undoStack.push(entry);
  if (state.undoStack.length > MAX_EDIT_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  syncEditSummary();
}

function pushRedoHistory(entry) {
  state.redoStack.push(entry);
  if (state.redoStack.length > MAX_EDIT_HISTORY) state.redoStack.shift();
  syncEditSummary();
}

function restoreUndoHistory(entry) {
  state.undoStack.push(entry);
  if (state.undoStack.length > MAX_EDIT_HISTORY) state.undoStack.shift();
  syncEditSummary();
}

function reindexEditHistory(history, removedColumnIndex) {
  return history
    .map((entry) => {
      if (entry.type === "cell-batch-value") {
        const changes = (entry.changes || [])
          .filter((change) => change.columnIndex !== removedColumnIndex)
          .map((change) =>
            change.columnIndex > removedColumnIndex
              ? { ...change, columnIndex: change.columnIndex - 1 }
              : change,
          );
        return changes.length ? { ...entry, changes } : null;
      }
      if (entry.columnIndex === removedColumnIndex) return null;
      return entry.columnIndex > removedColumnIndex
        ? { ...entry, columnIndex: entry.columnIndex - 1 }
        : entry;
    })
    .filter(Boolean);
}

function undoLastAction() {
  const entry = state.undoStack.pop();
  if (!entry) {
    syncEditSummary();
    return;
  }
  state.cellEdit = null;
  const focusEntry = entry.type === "cell-batch-value" ? entry.changes?.[0] : entry;
  if (focusEntry) focusOperationCell(focusEntry.rowIndex, focusEntry.columnIndex);
  if (entry.type === "cell-value") {
    const changed = setCellValue(entry.rowIndex, entry.columnIndex, entry.previousValue, {
      recordHistory: false, derivedOverride: entry.previousDerivedOverride,
    });
    refreshAfterCellValueChange(entry.rowIndex, entry.columnIndex);
    els.leftStatus.textContent = changed
      ? `已撤回编辑 R${entry.rowIndex + 2}C${entry.columnIndex + 1}`
      : "没有可撤回的内容变化";
  } else if (entry.type === "cell-batch-value") {
    const changes = entry.changes || [];
    const changedItems = [];
    for (const change of changes) {
      const changed = setCellValue(change.rowIndex, change.columnIndex, change.previousValue, {
        recordHistory: false,
        derivedOverride: change.previousDerivedOverride,
        invalidateCache: false,
        refreshIssues: false,
      });
      if (changed) changedItems.push(change);
    }
    refreshAfterCellValueBatchChange(changes);
    els.leftStatus.textContent = changedItems.length
      ? `已撤回粘贴 ${changedItems.length.toLocaleString()} 个 cell`
      : "没有可撤回的粘贴变化";
  } else if (entry.type === "cell-highlight") {
    setManualHighlight(entry.rowIndex, entry.columnIndex, entry.previousColor, { recordHistory: false });
    syncEditSummary();
    els.leftStatus.textContent = `已撤回高亮 R${entry.rowIndex + 2}C${entry.columnIndex + 1}`;
  }
  pushRedoHistory(entry);
  syncEditSummary();
}

function redoLastAction() {
  const entry = state.redoStack.pop();
  if (!entry) {
    syncEditSummary();
    return;
  }
  state.cellEdit = null;
  const focusEntry = entry.type === "cell-batch-value" ? entry.changes?.[0] : entry;
  if (focusEntry) focusOperationCell(focusEntry.rowIndex, focusEntry.columnIndex);
  if (entry.type === "cell-value") {
    const changed = setCellValue(entry.rowIndex, entry.columnIndex, entry.nextValue, {
      recordHistory: false, derivedOverride: entry.nextDerivedOverride,
    });
    refreshAfterCellValueChange(entry.rowIndex, entry.columnIndex);
    els.leftStatus.textContent = changed
      ? `已恢复编辑 R${entry.rowIndex + 2}C${entry.columnIndex + 1}`
      : "没有可恢复的内容变化";
  } else if (entry.type === "cell-batch-value") {
    const changes = entry.changes || [];
    const changedItems = [];
    for (const change of changes) {
      const changed = setCellValue(change.rowIndex, change.columnIndex, change.nextValue, {
        recordHistory: false,
        derivedOverride: change.nextDerivedOverride,
        invalidateCache: false,
        refreshIssues: false,
      });
      if (changed) changedItems.push(change);
    }
    refreshAfterCellValueBatchChange(changes);
    els.leftStatus.textContent = changedItems.length
      ? `已恢复粘贴 ${changedItems.length.toLocaleString()} 个 cell`
      : "没有可恢复的粘贴变化";
  } else if (entry.type === "cell-highlight") {
    setManualHighlight(entry.rowIndex, entry.columnIndex, entry.nextColor, { recordHistory: false });
    syncEditSummary();
    els.leftStatus.textContent = `已恢复高亮 R${entry.rowIndex + 2}C${entry.columnIndex + 1}`;
  }
  restoreUndoHistory(entry);
  syncEditSummary();
}

function renderSelectionToolbar() {
  const endpoints = getSelectionEndpoints();
  const hasSelection = Boolean(state.selected && endpoints && state.rows.length);
  const isEditing = isEditingSelectedCell();
  const showToolbar = hasSelection && !isEditing;
  els.selectionToolbar.classList.toggle("visible", showToolbar);
  els.selectionToolbar.setAttribute("aria-hidden", String(!showToolbar));
  if (!hasSelection) return;

  const rowCount = endpoints.endRowPosition - endpoints.startRowPosition + 1;
  const columnCount = endpoints.endColumnPosition - endpoints.startColumnPosition + 1;
  const cellCount = rowCount * columnCount;
  const isSingleCell = cellCount === 1;
  els.selectionToolbarStatus.textContent = isSingleCell
    ? `R${state.selected.rowIndex + 2}C${state.selected.columnIndex + 1} · ${state.headers[state.selected.columnIndex] || "单元格"}`
    : `${rowCount.toLocaleString()} 行 × ${columnCount.toLocaleString()} 列 · ${cellCount.toLocaleString()} 个单元格`;
  els.selectionEditButton.disabled = !isSingleCell;
  els.selectionHighlightButton.disabled = !isSingleCell;
  els.selectionOpenButton.disabled = !isSingleCell;
  els.selectionExcludeButton.disabled = rowCount < 1;
}

function setDetailPanelCollapsed(collapsed) {
  els.detailPanel.classList.toggle("collapsed", collapsed);
  els.mainLayout.classList.toggle("detail-collapsed", collapsed);
  els.restoreDetailButton.hidden = !collapsed;
  els.detailResizeHandle.hidden = collapsed;
  els.detailResizeHandle.tabIndex = collapsed ? -1 : 0;
  els.toggleDetailButton.setAttribute("aria-expanded", String(!collapsed));
  els.restoreDetailButton.setAttribute("aria-expanded", String(!collapsed));
  if (!collapsed) renderDetail();
}

function toggleDetailPanel(options = {}) {
  const collapsed = !els.detailPanel.classList.contains("collapsed");
  const update = () => setDetailPanelCollapsed(collapsed);
  const shouldTransition =
    options.animate !== false &&
    window.innerWidth > NARROW_LAYOUT_MAX_WIDTH &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    typeof document.startViewTransition === "function";
  if (shouldTransition) {
    document.startViewTransition(update);
    return;
  }
  update();
}

function renderDetail() {
  syncDetailMode();
  if (state.detailMode === "profile") {
    renderSelectionToolbar();
    syncEditSummary();
    renderColumnProfile();
    return;
  }
  const selected = state.selected;
  const hasSelection = Boolean(selected);
  const rawValue = selected ? getDataCellValue(selected.rowIndex, selected.columnIndex) : "";
  const isLoadingLargeCell = Boolean(selected && isLargeDataMode() && rawValue === undefined);
  const value = rawValue ?? "";
  const isEditing = isEditingSelectedCell();
  renderSelectionToolbar();
  syncEditSummary();
  syncCellEditControls(hasSelection, isEditing);
  els.loadMoreDetailButton.disabled = !hasSelection || isEditing || state.detailVisibleStart + state.detailVisibleChars >= value.length;
  els.loadMoreDetailButton.textContent = "下一页";
  els.detailContent.classList.toggle("mono", els.monoInput.checked);
  els.detailContent.classList.toggle("editing", isEditing);

  if (!selected) {
    state.cellEdit = null;
    els.detailMeta.innerHTML = "";
    applyCellMetaStyle(els.detailContent, null);
    els.detailContent.textContent = "";
    els.detailStatus.textContent = "未选择单元格";
    return;
  }

  if (isLoadingLargeCell) {
    applyCellMetaStyle(els.detailContent, null);
    els.detailContent.textContent = "正在读取完整单元格内容…";
    els.detailStatus.textContent = "读取中";
    els.loadMoreDetailButton.disabled = true;
    prefetchLargeCell(selected.rowIndex, selected.columnIndex, { modal: false });
    return;
  }

  const cellMeta = getCellMeta(selected.rowIndex, selected.columnIndex);
  const cellKey = getCellKey(selected.rowIndex, selected.columnIndex);
  const manualHighlight = getManualHighlight(selected.rowIndex, selected.columnIndex);
  els.detailMeta.innerHTML = "";
  const metaItems = [
    `行 ${selected.rowIndex + 2}`,
    `列 ${selected.columnIndex + 1}`,
    state.headers[selected.columnIndex] || "",
    `${String(value).length.toLocaleString()} 字符`,
    `${getLineCount(value).toLocaleString()} 行文本`,
  ];
  if (state.editedCells.has(cellKey)) metaItems.push("已编辑");
  if (manualHighlight) metaItems.push(`高亮：${manualHighlight}`);
  for (const item of metaItems) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = item;
    els.detailMeta.appendChild(pill);
  }

  if (isEditing) {
    renderCellEditor();
    els.detailStatus.textContent = `${String(state.cellEdit.value).length.toLocaleString()} 字符 · 编辑中`;
    els.leftStatus.textContent = `正在编辑 R${selected.rowIndex + 2}C${selected.columnIndex + 1}`;
    return;
  }

  const occurrences = countOccurrences(value, els.detailSearchInput.value, els.caseSensitiveInput.checked);
  renderTextContent(els.detailContent, value, els.detailSearchInput.value, state.detailVisibleChars, cellMeta, state.detailVisibleStart);
  const detailEnd = Math.min(value.length, state.detailVisibleStart + state.detailVisibleChars);
  els.detailStatus.textContent = `${(value.length ? state.detailVisibleStart + 1 : 0).toLocaleString()}～${detailEnd.toLocaleString()} / ${value.length.toLocaleString()} 字符 · 命中 ${occurrences.toLocaleString()}`;
  els.leftStatus.textContent = `选中 R${selected.rowIndex + 2}C${selected.columnIndex + 1}`;
}

function renderModal() {
  const cell = state.modalCell;
  if (!cell) return;
  const rawValue = getDataCellValue(cell.rowIndex, cell.columnIndex);
  if (isLargeDataMode() && rawValue === undefined) {
    els.modalContent.textContent = "正在读取完整单元格内容…";
    els.modalStatus.textContent = "读取中";
    els.loadMoreModalButton.disabled = true;
    prefetchLargeCell(cell.rowIndex, cell.columnIndex, { detail: false, modal: true });
    return;
  }
  const value = rawValue ?? "";
  const cellMeta = getCellMeta(cell.rowIndex, cell.columnIndex);
  const shown = String(value).slice(state.modalVisibleStart, state.modalVisibleStart + state.modalVisibleChars);
  const format = resolveModalFormat(shown, cellMeta);
  els.modalContent.classList.toggle("mono", els.modalMonoInput.checked);
  els.modalTitle.textContent = `R${cell.rowIndex + 2}C${cell.columnIndex + 1} · ${state.headers[cell.columnIndex] || ""}`;
  renderTextContent(els.modalContent, value, els.modalSearchInput.value, state.modalVisibleChars, cellMeta, state.modalVisibleStart);
  renderModalParsedContent(shown, format, cellMeta);
  const occurrences = countOccurrences(value, els.modalSearchInput.value, els.caseSensitiveInput.checked);
  els.modalDetectedFormat.textContent = els.modalFormatSelect.value === "auto"
    ? `自动：${MODAL_FORMAT_LABELS[format] || "纯文本"}`
    : MODAL_FORMAT_LABELS[format] || "纯文本";
  const modalEnd = Math.min(value.length, state.modalVisibleStart + state.modalVisibleChars);
  els.modalStatus.textContent = `${(value.length ? state.modalVisibleStart + 1 : 0).toLocaleString()}～${modalEnd.toLocaleString()} / ${value.length.toLocaleString()} 字符 · 命中 ${occurrences.toLocaleString()}`;
  els.loadMoreModalButton.disabled = state.modalVisibleStart + state.modalVisibleChars >= value.length;
  els.loadMoreModalButton.textContent = "下一页";
}

function openModalForCell(rowIndex, columnIndex) {
  state.modalCell = { rowIndex, columnIndex };
  state.modalVisibleChars = MODAL_CHUNK;
  state.modalVisibleStart = 0;
  els.modalSearchInput.value = els.detailSearchInput.value;
  els.modalFormatSelect.value = "auto";
  els.modalViewer.style.removeProperty("--modal-source-width");
  els.modalBackdrop.querySelector(".modal").style.removeProperty("--modal-width");
  els.modalBackdrop.querySelector(".modal").style.removeProperty("--modal-height");
  renderModal();
  prefetchLargeCell(rowIndex, columnIndex, { detail: false, modal: true });
  openManagedDialog(els.modalBackdrop, els.modalSearchInput);
}

function closeModal() {
  closeManagedDialog(els.modalBackdrop);
  state.modalCell = null;
  state.modalSplitResize = null;
  state.modalResize = null;
}

function openContextMenu(event, rowIndex, columnIndex) {
  event.preventDefault();
  selectCell(rowIndex, columnIndex);
  els.contextMenu.style.left = `${Math.min(event.clientX, window.innerWidth - 190)}px`;
  els.contextMenu.style.top = `${Math.min(event.clientY, window.innerHeight - 150)}px`;
  els.contextMenu.classList.add("open");
}

function closeContextMenu() {
  els.contextMenu.classList.remove("open");
}

function handleDocumentPointerDown(event) {
  state.lastPointerDownTarget = event.target instanceof Node ? event.target : null;
  if (!eventPathContains(event, els.contextMenu)) closeContextMenu();
}

function prefetchLargeCell(rowIndex, columnIndex, options = {}) {
  if (!isLargeDataMode()) return;
  const data = state.largeData;
  requestLargeCell(rowIndex, columnIndex).then((cell) => {
    if (data !== state.largeData || !cell) return;
    if (options.detail !== false) renderDetail();
    if (state.modalCell && options.modal !== false) renderModal();
  }).catch((error) => {
    if (data === state.largeData) els.leftStatus.textContent = `读取完整单元格失败：${error.message}`;
  });
}

function prefetchLargeRows(rowIndices, options = {}) {
  if (!isLargeDataMode()) return;
  const data = state.largeData;
  requestLargeRows(rowIndices, { cache: true }).then((rows) => {
    if (data !== state.largeData || !rows.length) return;
    renderGrid();
    if (options.detail !== false) renderDetail();
    if (state.modalCell && options.modal !== false) renderModal();
  }).catch((error) => {
    if (data === state.largeData) els.leftStatus.textContent = `读取大文件数据失败：${error.message}`;
  });
}
