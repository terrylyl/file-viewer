const columnFilterMenu = (() => {
  let activeColumnIndex = -1;
  let searchQuery = "";

  function close() {
    els.columnFilterPopover.classList.remove("open");
    els.columnFilterBackdrop.classList.remove("open");
    els.headerRow.querySelectorAll('.header-filter-button[aria-expanded="true"]')
      .forEach((button) => button.setAttribute("aria-expanded", "false"));
    activeColumnIndex = -1;
    searchQuery = "";
  }

  function positionColumnFilterPopover(anchorRect) {
    const popoverWidth = els.columnFilterPopover.offsetWidth || 360;
    const popoverHeight = els.columnFilterPopover.offsetHeight || 420;
    const margin = 8;
    const belowTop = anchorRect.bottom + 6;
    const aboveTop = anchorRect.top - popoverHeight - 6;
    const left = Math.max(margin, Math.min(anchorRect.left, window.innerWidth - popoverWidth - margin));
    const top = belowTop + popoverHeight <= window.innerHeight - margin || aboveTop < margin
      ? Math.max(margin, Math.min(belowTop, window.innerHeight - popoverHeight - margin))
      : aboveTop;
    els.columnFilterPopover.style.left = `${left}px`;
    els.columnFilterPopover.style.top = `${top}px`;
  }

  function open(anchor, columnIndex) {
    activeColumnIndex = columnIndex;
    searchQuery = "";
    refreshColumnName(columnIndex);
    els.columnFilterSearchInput.value = "";
    els.deleteCustomColumnButton.disabled = !isCustomColumn(columnIndex);
    els.deleteCustomColumnButton.title = isCustomColumn(columnIndex) ? "删除此自定义列" : "原始导入列不能删除";
    const rect = anchor.getBoundingClientRect();
    closeAddColumnPopover();
    closeConcatenateColumnPopover();
    els.columnsPopover.classList.remove("open");
    els.columnsButton.setAttribute("aria-expanded", "false");
    els.columnFilterPopover.classList.add("open");
    els.columnFilterBackdrop.classList.add("open");
    anchor.setAttribute("aria-expanded", "true");
    renderValues();
    positionColumnFilterPopover(rect);
    setPopoverTransformOrigin(els.columnFilterPopover, rect);
    els.columnFilterSearchInput.focus();
  }

  function getMenuFilteredValues(values) {
    if (!searchQuery) return values;
    const needle = normalizeForSearch(searchQuery, els.caseSensitiveInput.checked);
    return values.filter((item) => normalizeForSearch(item.value, els.caseSensitiveInput.checked).includes(needle));
  }

  function getConditionMatchedValues(columnIndex, values) {
    if (state.duplicateFilters.has(columnIndex)) {
      return values.filter((item) => item.value.trim() !== "" && item.count > 1);
    }
    const condition = normalizeColumnFilterCondition(getColumnFilter(columnIndex)?.condition);
    return condition ? values.filter((item) => evaluateColumnFilterCondition(item.value, condition)) : values;
  }

  function syncColumnFilterConditionControls(columnIndex) {
    const filter = getColumnFilter(columnIndex);
    const condition = normalizeColumnFilterCondition(filter?.condition);
    const type = state.duplicateFilters.has(columnIndex) ? "duplicate" : condition?.type || "";
    els.columnConditionOperatorSelect.value = type;
    els.columnConditionValueInput.value = condition?.value || "";
    syncConditionInput(type);
  }

  function syncConditionInput(type) {
    els.columnConditionValueInput.disabled = !columnFilterConditionNeedsValue(type);
    els.columnConditionValueLabelText.textContent = getColumnFilterConditionValueLabel(type);
    els.columnConditionValueInput.placeholder = getColumnFilterConditionValuePlaceholder(type);
    els.columnConditionHint.textContent = getColumnFilterConditionHint(type);
  }

  function changeConditionOperator() {
    const type = els.columnConditionOperatorSelect.value;
    syncConditionInput(type);
    if (type === "list-token-count-gte" || type === "distinct-list-token-count-gte") {
      els.columnConditionValueInput.value = els.columnConditionValueInput.value || "2";
    }
    if (type.startsWith("number-")) {
      els.columnConditionValueInput.value = els.columnConditionValueInput.value || "0";
    }
    if (type === "" || type === "non-empty" || type === "duplicate" || els.columnConditionValueInput.value.trim()) {
      updateCondition();
    }
  }

  function changeConditionValue() {
    const type = els.columnConditionOperatorSelect.value;
    updateCondition({
      keepDraftControls: columnFilterConditionNeedsValue(type) && !els.columnConditionValueInput.value.trim(),
    });
  }

  function updateCondition(options = {}) {
    const columnIndex = activeColumnIndex;
    if (columnIndex < 0) return;
    const type = els.columnConditionOperatorSelect.value;
    const value = columnFilterConditionNeedsValue(type) ? els.columnConditionValueInput.value : "";
    if (type === "duplicate" && !canRunLargeExpensiveOperation()) {
      showToast("超大文本文件暂不执行重复值统计，请改用文本或正则条件", { tone: "error" });
      return;
    }
    const allValues = getColumnUniqueValues(columnIndex);
    const next = cloneColumnFilter(getColumnFilter(columnIndex)) || { mode: "all", values: new Set() };
    if (type === "duplicate") {
      state.duplicateFilters.add(columnIndex);
      next.condition = null;
    } else {
      state.duplicateFilters.delete(columnIndex);
      next.condition = normalizeColumnFilterCondition({ type, value });
    }
    normalizeColumnFilter(columnIndex, next, allValues);
    recomputeView();
    renderValues({ syncControls: !options.keepDraftControls });
  }

  function renderValues(options = {}) {
    const syncControls = options.syncControls !== false;
    const columnIndex = activeColumnIndex;
    els.columnFilterValues.innerHTML = "";
    if (columnIndex < 0) {
      els.columnFilterSummary.textContent = "未选择列";
      if (syncControls) {
        els.columnConditionOperatorSelect.value = "";
        els.columnConditionValueInput.value = "";
        els.columnConditionValueInput.disabled = true;
        els.columnConditionValueLabelText.textContent = getColumnFilterConditionValueLabel("");
        els.columnConditionValueInput.placeholder = getColumnFilterConditionValuePlaceholder("");
        els.columnConditionHint.textContent = getColumnFilterConditionHint("");
      }
      return;
    }
    if (syncControls) syncColumnFilterConditionControls(columnIndex);

    const allValues = getColumnUniqueValues(columnIndex);
    const conditionMatchedValues = getConditionMatchedValues(columnIndex, allValues);
    const visibleValues = getConditionMatchedValues(columnIndex, getMenuFilteredValues(allValues));
    const shownValues = visibleValues.slice(0, 500);
    if (isColumnValuePending(columnIndex) && !allValues.length) {
      els.columnFilterSummary.textContent = "正在统计本列值...";
      const loading = document.createElement("div");
      loading.className = "filter-summary";
      loading.style.padding = "10px";
      loading.textContent = "正在统计本列值，完成后会自动刷新";
      els.columnFilterValues.appendChild(loading);
      return;
    }
    const filter = getColumnFilter(columnIndex);
    const duplicateCondition = state.duplicateFilters.has(columnIndex);
    const condition = duplicateCondition
      ? { type: "duplicate" }
      : normalizeColumnFilterCondition(filter?.condition);
    const selectedCount = condition
      ? conditionMatchedValues.filter((item) => isColumnFilterValueSelected(columnIndex, item.value)).length
      : getColumnFilterSelectedCount(columnIndex, allValues);
    const totalCount = condition ? conditionMatchedValues.length : allValues.length;
    const conditionLabel = duplicateCondition ? "重复值" : getColumnFilterConditionLabel(condition);
    const conditionText = conditionLabel ? `，条件：${conditionLabel}` : "";
    const truncatedText = state.columnValueTruncated.has(String(columnIndex)) ? "，长文本或高基数值已省略" : "";
    els.columnFilterSummary.textContent = `已选择 ${selectedCount} / ${totalCount} 个值，当前显示 ${shownValues.length} 个${conditionText}${truncatedText}`;

    if (!shownValues.length) {
      const empty = document.createElement("div");
      empty.className = "filter-summary";
      empty.style.padding = "10px";
      empty.textContent = "没有匹配的值";
      els.columnFilterValues.appendChild(empty);
      return;
    }

    for (const item of shownValues) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = isColumnFilterValueSelected(columnIndex, item.value);
      checkbox.addEventListener("change", () => {
        updateColumnFilterValue(columnIndex, item.value, checkbox.checked, allValues);
        recomputeView();
        renderValues();
      });

      const valueText = document.createElement("span");
      valueText.className = "filter-value-text";
      valueText.title = item.value;
      valueText.textContent = item.value === "" ? "(空白)" : item.value;

      const count = document.createElement("span");
      count.className = "filter-value-count";
      count.textContent = String(item.count);

      label.append(checkbox, valueText, count);
      els.columnFilterValues.appendChild(label);
    }
  }

  function setVisibleValues(checked) {
    const columnIndex = activeColumnIndex;
    if (columnIndex < 0) return;
    const allValues = getColumnUniqueValues(columnIndex);
    updateColumnFilterValues(columnIndex, getConditionMatchedValues(columnIndex, getMenuFilteredValues(allValues)), checked, allValues);
    recomputeView();
    renderValues();
  }

  function clear() {
    const columnIndex = activeColumnIndex;
    if (columnIndex < 0) return;
    clearColumnFilter(columnIndex);
    recomputeView();
    renderValues();
  }

  function hideFilteredRows() {
    excludeRows(state.viewIndices, "当前结果");
    close();
  }

  function sort(direction) {
    if (activeColumnIndex < 0) return;
    if (!canRunLargeExpensiveOperation()) {
      showToast("超大文本文件暂不执行整列排序", { tone: "error" });
      return;
    }
    state.sort = { column: activeColumnIndex, direction };
    recomputeView();
    close();
  }

  function refreshColumnName(columnIndex) {
    if (columnIndex !== activeColumnIndex) return;
    els.columnFilterTitle.textContent = `${columnIndex + 1}. ${state.headers[columnIndex] || ""}`;
    els.renameColumnInput.value = state.headers[columnIndex] || "";
    els.restoreColumnNameButton.disabled = state.headers[columnIndex] === state.originalHeaders[columnIndex];
  }

  function search(query) {
    searchQuery = query;
    renderValues();
  }

  function onValuesReply(columnIndex, error) {
    if (activeColumnIndex !== columnIndex) return;
    if (error !== undefined) els.columnFilterSummary.textContent = `本列值统计失败：${error}`;
    else renderValues();
  }

  return Object.freeze({
    get columnIndex() { return activeColumnIndex; },
    open,
    close,
    refresh: renderValues,
    refreshColumnName,
    search,
    changeConditionOperator,
    changeConditionValue,
    setVisibleValues,
    clear,
    hideFilteredRows,
    sort,
    onValuesReply,
  });
})();
