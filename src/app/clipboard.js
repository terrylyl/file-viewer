function selectionIncludesHeaders(range = state.selectionRange) {
  if (!range) return false;
  return range.type === "columns" || range.type === "all";
}

function buildClipboardHtmlRow(cells, tagName = "td") {
  const cellsHtml = cells
    .map((cell) => {
      const rawText = String(cell == null ? "" : cell);
      const html = escapeHtml(rawText).replace(/\r\n|\r|\n/g, '<br style="mso-data-placement:same-cell;">');
      const sheetsValue = escapeHtml(JSON.stringify({ 1: 2, 2: rawText }));
      return `<${tagName} data-sheets-value="${sheetsValue}" style="mso-number-format:'\\@';white-space:pre-wrap;">${html}</${tagName}>`;
    })
    .join("");
  return `<tr>${cellsHtml}</tr>`;
}

async function getSelectionCopyPayload() {
  const endpoints = getSelectionEndpoints();
  if (!endpoints) {
    let value = getSelectedValue();
    if (state.selected && isLargeDataMode() && getDataCellValue(state.selected.rowIndex, state.selected.columnIndex) === undefined) {
      const cell = await requestLargeCell(state.selected.rowIndex, state.selected.columnIndex);
      value = cell?.value || "";
    }
    return {
      plainText: formatPlainClipboardCell(value),
      html: `<table><tbody>${buildClipboardHtmlRow([value])}</tbody></table>`,
    };
  }

  const columns = getVisibleColumnIndexes().slice(endpoints.startColumnPosition, endpoints.endColumnPosition + 1);
  const plainRows = [];
  const htmlRows = [];
  if (selectionIncludesHeaders()) {
    const headers = columns.map((columnIndex) => state.headers[columnIndex] || "");
    plainRows.push(headers.map(formatPlainClipboardCell).join("\t"));
    htmlRows.push(buildClipboardHtmlRow(headers, "th"));
  }
  const selectedRowIndexes = state.viewIndices.slice(endpoints.startRowPosition, endpoints.endRowPosition + 1);
  if (isLargeDataMode() && !canRunLargeExpensiveOperation() && selectedRowIndexes.length > LARGE_CLIPBOARD_MAX_ROWS) {
    throw new Error(`超大文件一次最多复制 ${LARGE_CLIPBOARD_MAX_ROWS} 行；请缩小选区或使用流式 CSV 导出`);
  }
  const largeRows = isLargeDataMode() ? await getLargeDataRows(selectedRowIndexes) : null;
  for (let rowPosition = endpoints.startRowPosition; rowPosition <= endpoints.endRowPosition; rowPosition += 1) {
    const row = largeRows
      ? largeRows[rowPosition - endpoints.startRowPosition]
      : getDataRow(state.viewIndices[rowPosition]);
    const cells = columns.map((columnIndex) => row?.[columnIndex] || "");
    plainRows.push(cells.map(formatPlainClipboardCell).join("\t"));
    htmlRows.push(buildClipboardHtmlRow(cells));
  }
  return {
    plainText: plainRows.join("\r\n"),
    html: `<table><tbody>${htmlRows.join("")}</tbody></table>`,
  };
}

async function copySelection() {
  const loadToken = state.loadToken;
  try {
    const payload = await getSelectionCopyPayload();
    return isCurrentLoad(loadToken) && await copyClipboardPayload(payload);
  } catch (error) {
    if (isCurrentLoad(loadToken)) els.leftStatus.textContent = `复制失败：${error.message}`;
    return false;
  }
}

function parseClipboardTable(text) {
  const source = String(text ?? "").replace(/(?:\r\n|\r|\n)$/, "");
  if (!source) return [];
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === '"') {
      if (inQuotes && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (!inQuotes && ch === "\t") {
      row.push(field);
      field = "";
      continue;
    }

    if (!inQuotes && (ch === "\r" || ch === "\n")) {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (ch === "\r" && source[index + 1] === "\n") index += 1;
      continue;
    }

    field += ch;
  }

  row.push(field);
  rows.push(row);
  return rows;
}

function getPastedColumnCount(rows) {
  let count = 0;
  for (const row of rows) {
    if (row.length > count) count = row.length;
  }
  return count;
}

function buildClipboardHeaders(rawHeaders, columnCount) {
  return Array.from({ length: columnCount }, (_, index) => {
    const value = rawHeaders[index] == null || rawHeaders[index] === "" ? `Column ${index + 1}` : rawHeaders[index];
    return String(value);
  });
}

function buildClipboardDataset(text, firstRowAsHeader) {
  const startedAt = Date.now();
  const rows = parseClipboardTable(text).filter((row) =>
    row.some((cell) => String(cell == null ? "" : cell).trim() !== ""),
  );
  const columnCount = getPastedColumnCount(rows);
  if (!rows.length || !columnCount) throw new Error("剪贴板中没有可导入的表格数据");
  const rawHeaders = firstRowAsHeader ? rows[0] : [];
  const sourceRows = firstRowAsHeader ? rows.slice(1) : rows;
  const headers = buildClipboardHeaders(rawHeaders, columnCount);
  const normalizedRows = sourceRows.map((row) =>
    Array.from({ length: columnCount }, (_, index) => (row[index] == null ? "" : String(row[index]))),
  );
  return {
    headers,
    rows: normalizedRows,
    issues: analyzeRows(headers, normalizedRows),
    file: {
      name: "剪贴板表格",
      size: String(text || "").length,
      encoding: "Clipboard",
      delimiter: "Tab",
      parseMs: Date.now() - startedAt,
      kind: "Clipboard",
    },
  };
}

async function readClipboardText() {
  if (!navigator.clipboard?.readText) throw new Error("当前浏览器不支持读取剪贴板，请改用文件导入");
  return navigator.clipboard.readText();
}

function updateClipboardImportButton() {
  els.clipboardImportButton.disabled = Boolean(state.headers.length || state.rows.length);
  els.clipboardImportButton.title = els.clipboardImportButton.disabled
    ? "已载入数据；如需从剪贴板导入，请刷新页面"
    : "从剪贴板导入表格";
}

function openClipboardImportPopover(anchor) {
  if (state.headers.length || state.rows.length) {
    els.leftStatus.textContent = "已载入数据；如需从剪贴板导入，请刷新页面";
    return;
  }
  els.clipboardFirstRowHeaderInput.checked = true;
  const rect = anchor.getBoundingClientRect();
  els.clipboardImportPopover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 340))}px`;
  els.clipboardImportPopover.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 220))}px`;
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  closeAddColumnPopover();
  closeConcatenateColumnPopover();
  columnFilterMenu.close();
  closeContextMenu();
  els.clipboardImportPopover.classList.add("open");
  els.clipboardImportButton.setAttribute("aria-expanded", "true");
  setPopoverTransformOrigin(els.clipboardImportPopover, rect);
  els.confirmClipboardImportButton.focus();
}

function closeClipboardImportPopover() {
  els.clipboardImportPopover.classList.remove("open");
  els.clipboardImportButton.setAttribute("aria-expanded", "false");
}

async function importClipboardTable() {
  if (state.headers.length || state.rows.length) {
    els.leftStatus.textContent = "已载入数据；如需从剪贴板导入，请刷新页面";
    return;
  }
  const loadToken = beginLoad();
  resetExcelWorkbook();
  try {
    const text = await readClipboardText();
    if (!isCurrentLoad(loadToken)) return;
    const dataset = buildClipboardDataset(text, els.clipboardFirstRowHeaderInput.checked);
    state.sourceFileHandle = null;
    setDataset(dataset);
    els.fileHint.textContent = dataset.file.name;
    els.fileHint.title = "从剪贴板导入的表格";
    closeClipboardImportPopover();
    els.leftStatus.textContent = `已从剪贴板导入 ${dataset.rows.length.toLocaleString()} 行 × ${dataset.headers.length.toLocaleString()} 列`;
  } catch (error) {
    if (!isCurrentLoad(loadToken)) return;
    els.leftStatus.textContent = `剪贴板导入失败：${error.message}`;
  }
}

function pasteClipboardTextIntoSelection(text) {
  const pastedRows = parseClipboardTable(text);
  const pastedColumnCount = getPastedColumnCount(pastedRows);
  if (!pastedRows.length || !pastedColumnCount) return false;
  if (!state.selected) {
    els.leftStatus.textContent = "请先选中一个自定义列单元格再粘贴";
    return true;
  }

  const visibleColumns = getVisibleColumnIndexes();
  const startRowPosition = getVisibleRowPosition(state.selected.rowIndex);
  const startColumnPosition = visibleColumns.indexOf(state.selected.columnIndex);
  if (startRowPosition < 0 || startColumnPosition < 0) {
    els.leftStatus.textContent = "当前选区不可粘贴";
    return true;
  }

  const targetColumns = visibleColumns.slice(startColumnPosition, startColumnPosition + pastedColumnCount);
  if (targetColumns.length < pastedColumnCount) {
    els.leftStatus.textContent = "粘贴区域超出可见列，请先新增或显示足够的自定义列";
    return true;
  }

  if (!targetColumns.every((columnIndex) => isCustomColumn(columnIndex))) {
    els.leftStatus.textContent = "只能向自定义列粘贴，原始导入列不可修改";
    return true;
  }

  const writableRowCount = Math.min(pastedRows.length, state.viewIndices.length - startRowPosition);
  if (writableRowCount <= 0) {
    els.leftStatus.textContent = "粘贴区域超出当前可见行";
    return true;
  }

  const anchor = { ...state.selected };
  const cells = [];
  for (let rowOffset = 0; rowOffset < writableRowCount; rowOffset += 1) {
    const rowIndex = state.viewIndices[startRowPosition + rowOffset];
    for (let columnOffset = 0; columnOffset < pastedColumnCount; columnOffset += 1) {
      const columnIndex = targetColumns[columnOffset];
      const nextValue = String(pastedRows[rowOffset]?.[columnOffset] ?? "");
      cells.push({ rowIndex, columnIndex, nextValue });
    }
  }
  const endRowIndex = state.viewIndices[startRowPosition + writableRowCount - 1];
  const endColumnIndex = targetColumns[targetColumns.length - 1];
  const applyValues = (previousValues) => {
    const changes = [];
    cells.forEach(({ rowIndex, columnIndex, nextValue }, index) => {
      const previousValue = previousValues[index];
      const changed = setCellValue(rowIndex, columnIndex, nextValue, {
        previousValue,
        recordHistory: false,
        invalidateCache: false,
        refreshIssues: false,
      });
      if (changed) changes.push({ rowIndex, columnIndex, previousValue, nextValue });
    });
    selectCellRange(anchor.rowIndex, anchor.columnIndex, endRowIndex, endColumnIndex, { silent: true });
    if (changes.length) {
      pushEditHistory({ type: "cell-batch-value", changes });
      refreshAfterCellValueBatchChange(changes);
    } else {
      renderGrid();
      renderDetail();
      syncEditSummary();
    }

    const truncatedRows = pastedRows.length - writableRowCount;
    const baseStatus = `已粘贴 ${writableRowCount.toLocaleString()} 行 × ${pastedColumnCount.toLocaleString()} 列`;
    const changeStatus = changes.length ? `，变更 ${changes.length.toLocaleString()} 个 cell` : "，内容未变化";
    els.leftStatus.textContent = truncatedRows > 0
      ? `${baseStatus}${changeStatus}，超出 ${truncatedRows.toLocaleString()} 行未写入`
      : `${baseStatus}${changeStatus}`;
  };
  if (isLargeDataMode()) {
    const loadToken = state.loadToken;
    els.leftStatus.textContent = "正在读取粘贴目标的原始内容…";
    readDataCellValues(cells).then((values) => {
      if (!isCurrentLoad(loadToken)) return;
      if (values) applyValues(values);
      else els.leftStatus.textContent = "粘贴目标已更改，请重新粘贴";
    }).catch((error) => {
      if (isCurrentLoad(loadToken)) els.leftStatus.textContent = `粘贴失败：${error.message}`;
    });
  } else {
    applyValues(cells.map(({ rowIndex, columnIndex }) => String(getDataCellValue(rowIndex, columnIndex) ?? "")));
  }
  return true;
}

function formatPlainClipboardCell(value) {
  const text = String(value == null ? "" : value);
  if (!/[\t\r\n"]/.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

async function copyClipboardPayload(payload) {
  if (navigator.clipboard?.write && window.ClipboardItem) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([payload.html], { type: "text/html" }),
          "text/plain": new Blob([payload.plainText], { type: "text/plain" }),
        }),
      ]);
      els.leftStatus.textContent = "已复制到剪贴板";
      showToast("已复制选区到剪贴板");
      return;
    } catch (error) {
      // Fall back to text-only copy below.
    }
  }
  await copyText(payload.plainText);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  els.leftStatus.textContent = "已复制到剪贴板";
  showToast("已复制到剪贴板");
}

async function copySelectedRow() {
  if (!state.selected) return;
  const loadToken = state.loadToken;
  try {
    const visibleColumns = getVisibleColumnIndexes();
    const row = isLargeDataMode()
      ? (await getLargeDataRows([state.selected.rowIndex]))[0]
      : getDataRow(state.selected.rowIndex);
    if (!row || !isCurrentLoad(loadToken)) return;
    await copyText(visibleColumns.map((col) => row[col] || "").join("\t"));
  } catch (error) {
    if (isCurrentLoad(loadToken)) els.leftStatus.textContent = `复制当前行失败：${error.message}`;
  }
}

function copySelectedHeader() {
  if (!state.selected) return;
  copyText(state.headers[state.selected.columnIndex] || "");
}
