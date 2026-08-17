const LARGE_EXPORT_BATCH_ROWS = 10;
// 估算平均行字节数时最多采样这么多行。只用于"按目标大小"换算每份行数，
// 切出来的边界仍是精确行号，采样不准只会让文件大小偏离目标，不会切错。
const EXPORT_SIZE_SAMPLE_ROWS = 200;

function getExportSplitMode() {
  return els.exportSplitModeSelect.value || "none";
}

function readExportNumberInput(input, fallback) {
  const value = Math.floor(Number(input.value));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function getExportSplitCount() {
  return readExportNumberInput(els.exportSplitCountInput, 1);
}

function getExportSplitRowsPerPart() {
  return readExportNumberInput(els.exportSplitRowsInput, 0);
}

function getExportSplitTargetBytes() {
  return readExportNumberInput(els.exportSplitSizeInput, 0) * 1024 * 1024;
}

// 大文件模式拿不到全部行，用 文件大小/总行数；内存模式采样若干行，按导出后
// （转义 + 分隔符 + CRLF）的实际字节数平均。
function estimateExportRowBytes() {
  const visibleColumns = getVisibleColumnIndexes();
  if (!visibleColumns.length) return 0;
  if (isLargeDataMode()) {
    const size = Number(state.file?.size || 0);
    const rows = Number(state.largeData?.rowCount || state.viewIndices.length || 0);
    return size > 0 && rows > 0 ? size / rows : 0;
  }
  const sampleCount = Math.min(EXPORT_SIZE_SAMPLE_ROWS, state.viewIndices.length);
  if (!sampleCount) return 0;
  const step = Math.max(1, Math.floor(state.viewIndices.length / sampleCount));
  const encoder = new TextEncoder();
  let totalBytes = 0;
  let sampled = 0;
  for (let position = 0; position < state.viewIndices.length && sampled < sampleCount; position += step) {
    const row = state.rows[state.viewIndices[position]];
    if (!row) continue;
    const line = visibleColumns.map((col) => escapeCsv(row[col] || "")).join(",");
    // +2 是行尾的 CRLF，与 exportFilteredCsv 实际写出的一致
    totalBytes += encoder.encode(line).byteLength + 2;
    sampled += 1;
  }
  return sampled ? totalBytes / sampled : 0;
}

function getExportSplitPlan() {
  return {
    mode: getExportSplitMode(),
    partCount: getExportSplitCount(),
    rowsPerPart: getExportSplitRowsPerPart(),
    targetBytes: getExportSplitTargetBytes(),
    averageRowBytes: estimateExportRowBytes(),
    ranges: state.exportCustomRanges,
  };
}

function getExportSplitRanges() {
  return resolveExportSplitRanges(getExportSplitPlan(), state.viewIndices.length);
}

function getExportBaseName() {
  return state.file?.name ? state.file.name.replace(/\.[^.]+$/, "") : "filtered";
}

function getRowWindowSummary(rowWindow = state.rowWindow) {
  const normalized = normalizeRowWindow(rowWindow);
  if (normalized.mode === "first") return `当前保留前 ${normalized.count.toLocaleString()} 行`;
  if (normalized.mode === "range") {
    return `当前保留第 ${normalized.start.toLocaleString()}～${normalized.end.toLocaleString()} 行`;
  }
  return "当前保留全部结果";
}

function syncRowFilterDraftControls() {
  const mode = els.rowFilterModeSelect.value;
  els.rowFilterCountLabel.hidden = mode !== "first";
  els.rowFilterRangeFields.hidden = mode !== "range";
  els.rowFilterStatus.classList.remove("error");
  if (mode === "first") {
    const count = Math.floor(Number(els.rowFilterCountInput.value));
    els.rowFilterStatus.textContent = Number.isFinite(count) && count > 0
      ? `将保留当前结果的前 ${count.toLocaleString()} 行`
      : "请输入大于 0 的行数";
  } else if (mode === "range") {
    const start = Math.floor(Number(els.rowFilterStartInput.value));
    const end = Math.floor(Number(els.rowFilterEndInput.value));
    els.rowFilterStatus.textContent = Number.isFinite(start) && Number.isFinite(end) && start > 0 && end >= start
      ? `将保留当前结果的第 ${start.toLocaleString()}～${end.toLocaleString()} 行`
      : "请输入有效范围，结束行不能小于起始行";
  } else {
    els.rowFilterStatus.textContent = "当前保留全部结果";
  }
}

function syncRowFilterControls() {
  const rowWindow = normalizeRowWindow(state.rowWindow);
  els.rowFilterModeSelect.value = rowWindow.mode;
  if (rowWindow.mode === "first") els.rowFilterCountInput.value = String(rowWindow.count);
  if (rowWindow.mode === "range") {
    els.rowFilterStartInput.value = String(rowWindow.start);
    els.rowFilterEndInput.value = String(rowWindow.end);
  }
  syncRowFilterDraftControls();
}

function closeRowFilterPopover() {
  els.rowFilterPopover.classList.remove("open");
  els.rowFilterButton.setAttribute("aria-expanded", "false");
}

function openRowFilterPopover(anchor = els.rowFilterButton) {
  if (els.rowFilterButton.disabled) return;
  closeClipboardImportPopover();
  closeAddColumnPopover();
  closeConcatenateColumnPopover();
  closeColumnFilterMenu();
  closeExportPopover();
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  syncRowFilterControls();
  els.rowFilterPopover.classList.add("open");
  els.rowFilterButton.setAttribute("aria-expanded", "true");
  const rect = anchor.getBoundingClientRect();
  const width = els.rowFilterPopover.offsetWidth || 360;
  const height = els.rowFilterPopover.offsetHeight || 330;
  els.rowFilterPopover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
  els.rowFilterPopover.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8))}px`;
  setPopoverTransformOrigin(els.rowFilterPopover, rect);
  els.rowFilterModeSelect.focus();
}

function applyRowFilter() {
  const mode = els.rowFilterModeSelect.value;
  let next = { mode: "all" };
  if (mode === "first") {
    const count = Math.floor(Number(els.rowFilterCountInput.value));
    if (!Number.isFinite(count) || count < 1) {
      els.rowFilterStatus.textContent = "请输入大于 0 的行数";
      els.rowFilterStatus.classList.add("error");
      return;
    }
    next = { mode: "first", count };
  } else if (mode === "range") {
    const start = Math.floor(Number(els.rowFilterStartInput.value));
    const end = Math.floor(Number(els.rowFilterEndInput.value));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
      els.rowFilterStatus.textContent = "请输入有效范围，结束行不能小于起始行";
      els.rowFilterStatus.classList.add("error");
      return;
    }
    next = { mode: "range", start, end };
  }
  state.rowWindow = next;
  recomputeView();
  closeRowFilterPopover();
  showToast(getRowWindowSummary(next));
}

function clearRowWindow() {
  state.rowWindow = { mode: "all" };
  recomputeView();
  if (els.rowFilterPopover.classList.contains("open")) syncRowFilterControls();
}

// 边界联动改了邻居的数字，它的输入框和行数格要跟着刷新——但不能重建整块 DOM，
// 那会打断正在输入的光标。只把受影响的那一行同步过去。
function syncNeighbourRangeInputs(changedIndex) {
  const rows = els.exportSplitRanges.querySelectorAll(".export-range-row");
  for (const offset of [-1, 1]) {
    const index = changedIndex + offset;
    const range = state.exportCustomRanges[index];
    const row = rows[index];
    if (!range || !row) continue;
    const inputs = row.querySelectorAll(".export-range-input");
    if (inputs[0]) inputs[0].value = String(range.start);
    if (inputs[1]) inputs[1].value = String(range.end);
    const count = row.querySelector(".export-range-count");
    const size = Number(range.end) - Number(range.start) + 1;
    if (count) count.textContent = Number.isFinite(size) && size > 0 ? `${size.toLocaleString()} 行` : "无效";
  }
}

// 自定义范围列表：每行一个「起始 / 结束 / 行数」，末尾一个删除按钮。
function renderExportRangeRows() {
  const totalRows = state.viewIndices.length;
  els.exportSplitRanges.innerHTML = "";
  const editable = getExportSplitMode() === "custom";
  const ranges = editable ? state.exportCustomRanges : getExportSplitRanges();
  ranges.forEach((range, index) => {
    const row = document.createElement("div");
    row.className = "export-range-row";

    const label = document.createElement("span");
    label.className = "export-range-label";
    label.textContent = `第 ${index + 1} 份`;
    row.appendChild(label);

    const count = document.createElement("span");
    count.className = "export-range-count muted";
    // 边敲边改时不重建整块 DOM（光标会被打断），所以这一格自己更新
    const syncCount = (start, end) => {
      const size = Math.floor(Number(end)) - Math.floor(Number(start)) + 1;
      count.textContent = Number.isFinite(size) && size > 0 ? `${size.toLocaleString()} 行` : "无效";
    };
    syncCount(range.start, range.end);

    const startInput = document.createElement("input");
    startInput.type = "number";
    startInput.min = "1";
    startInput.className = "export-range-input";
    startInput.value = String(range.start);
    startInput.disabled = !editable;
    startInput.setAttribute("aria-label", `第 ${index + 1} 份起始行`);
    row.appendChild(startInput);

    const dash = document.createElement("span");
    dash.className = "muted";
    dash.textContent = "～";
    row.appendChild(dash);

    const endInput = document.createElement("input");
    endInput.type = "number";
    endInput.min = "1";
    endInput.className = "export-range-input";
    endInput.value = String(range.end);
    endInput.disabled = !editable;
    endInput.setAttribute("aria-label", `第 ${index + 1} 份结束行`);
    row.appendChild(endInput);
    row.appendChild(count);

    // 改的是一条分界线，紧挨着的那一份要跟着走，否则每次都得记着改第二个数字，
    // 中间态还会一直报空隙。邻居被联动时它的输入框也要跟着刷新。
    //
    // 是否联动只在**拿到焦点时**判定一次：清空输入框会把 end 变成 0，
    // 逐键重新判定会在第一次按键后就认为两份不再相邻，联动静默失效。
    let linkedEdge = false;
    const captureLink = (edge) => {
      linkedEdge = isSharedExportBoundary(state.exportCustomRanges, index, edge);
    };
    const onRangeInput = (edge, input) => {
      state.exportCustomRanges = moveExportRangeBoundary(
        state.exportCustomRanges,
        index,
        edge,
        input.value,
        state.viewIndices.length,
        { linked: linkedEdge },
      );
      syncCount(state.exportCustomRanges[index].start, state.exportCustomRanges[index].end);
      syncNeighbourRangeInputs(index);
      updateExportPanel({ keepRangeFocus: true });
    };
    startInput.addEventListener("focus", () => captureLink("start"));
    endInput.addEventListener("focus", () => captureLink("end"));
    startInput.addEventListener("input", () => onRangeInput("start", startInput));
    endInput.addEventListener("input", () => onRangeInput("end", endInput));

    if (editable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "ghost export-range-remove";
      remove.textContent = "删除";
      remove.setAttribute("aria-label", `删除第 ${index + 1} 份`);
      remove.addEventListener("click", () => {
        state.exportCustomRanges.splice(index, 1);
        updateExportPanel();
      });
      row.appendChild(remove);
    }

    els.exportSplitRanges.appendChild(row);
  });

  if (!ranges.length) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = totalRows
      ? "当前参数切不出有效范围"
      : "当前视图没有可导出的行";
    els.exportSplitRanges.appendChild(empty);
  }
}

function setExportCustomRanges(ranges) {
  state.exportCustomRanges = ranges.map((range) => ({ start: range.start, end: range.end }));
  els.exportSplitModeSelect.value = "custom";
  updateExportPanel();
}

// 三个启发式按钮：把当前参数算出的范围灌进自定义列表，之后仍可逐行手改。
function fillExportRangesEvenly() {
  setExportCustomRanges(planEvenExportRanges(state.viewIndices.length, getExportSplitCount()));
}

function fillExportRangesByRows() {
  setExportCustomRanges(planExportRangesByRowsPerPart(state.viewIndices.length, getExportSplitRowsPerPart()));
}

function fillExportRangesBySize() {
  const ranges = planExportRangesByTargetBytes(
    state.viewIndices.length,
    estimateExportRowBytes(),
    getExportSplitTargetBytes(),
  );
  if (!ranges.length) {
    els.exportSplitStatus.textContent = "无法按目标大小估算（行数或平均行大小为 0），请改用每份行数";
    els.exportSplitStatus.classList.add("error");
    return;
  }
  setExportCustomRanges(ranges);
}

function repairExportRangeList() {
  setExportCustomRanges(repairExportRanges(state.exportCustomRanges, state.viewIndices.length));
}

// 「在第 N 行后切分」：把 4000 拆成 500 + 3500 只需要这一步。
function cutExportRangeAtRow() {
  const totalRows = state.viewIndices.length;
  const cut = Math.floor(Number(els.exportSplitCutInput.value));
  const next = splitExportRangeAt(state.exportCustomRanges, cut, totalRows);
  if (!next) {
    els.exportSplitStatus.textContent = Number.isFinite(cut) && cut >= 1 && cut < totalRows
      ? `第 ${cut.toLocaleString()} 行已经是某一份的边界，或不在任何范围内`
      : `请输入 1 ～ ${Math.max(1, totalRows - 1).toLocaleString()} 之间的行号`;
    els.exportSplitStatus.classList.add("error");
    return;
  }
  setExportCustomRanges(next);
  els.exportSplitCutInput.value = "";
}

// 「再切一份」：覆盖不全时先补上没被覆盖的尾巴，否则把最后一份对半切。
// 以前是追加一个 `{总行数, 总行数}` 的单行范围，和前一份重叠，一按就报错。
function addExportRange() {
  const totalRows = state.viewIndices.length;
  const ranges = clampExportRanges(state.exportCustomRanges, totalRows);
  const covered = ranges.reduce((max, range) => Math.max(max, range.end), 0);
  if (covered < totalRows) {
    setExportCustomRanges([...ranges, { start: covered + 1, end: totalRows }]);
    return;
  }
  const last = ranges[ranges.length - 1];
  if (!last || last.end <= last.start) {
    els.exportSplitStatus.textContent = "最后一份只有一行，切不开了；改用「在第 N 行后切分」指定切点";
    els.exportSplitStatus.classList.add("error");
    return;
  }
  const middle = last.start + Math.floor((last.end - last.start) / 2);
  setExportCustomRanges(splitExportRangeAt(ranges, middle, totalRows) || ranges);
}

function syncExportSplitControls() {
  const mode = getExportSplitMode();
  const hasRows = state.viewIndices.length > 0;
  els.exportSplitCountLabel.hidden = mode !== "count";
  els.exportSplitRowsLabel.hidden = mode !== "rows";
  els.exportSplitSizeLabel.hidden = mode !== "size";
  els.exportSplitPanel.hidden = mode === "none";
  els.exportSplitCut.hidden = mode !== "custom";
  els.exportSplitFill.hidden = mode !== "custom";
  els.exportAddRangeButton.hidden = mode !== "custom";
  els.exportSplitCutInput.disabled = !hasRows;
  els.exportSplitCutButton.disabled = !hasRows;
  els.exportSplitCutInput.max = String(Math.max(1, state.viewIndices.length - 1));
  els.exportSplitModeSelect.disabled = !hasRows;
  els.exportSplitCountInput.disabled = !hasRows;
  els.exportSplitRowsInput.disabled = !hasRows;
  els.exportSplitSizeInput.disabled = !hasRows;
}

function updateExportPanel(options = {}) {
  const rowCount = state.viewIndices.length;
  const columnCount = getVisibleColumnIndexes().length;
  const format = els.exportFormatSelect.value.toUpperCase();
  const mode = getExportSplitMode();
  els.exportSummary.textContent = rowCount
    ? `将导出当前视图中的 ${rowCount.toLocaleString()} 行 × ${columnCount.toLocaleString()} 列。`
    : "当前视图没有可导出的行。";

  syncExportSplitControls();
  // 输入框正在被连续敲键时不要重建 DOM，否则光标会被打断
  if (!options.keepRangeFocus) renderExportRangeRows();

  const ranges = mode === "custom"
    ? clampExportRanges(state.exportCustomRanges, rowCount)
    : getExportSplitRanges();
  const summary = summarizeExportRanges(ranges);
  const problems = mode === "none" || !rowCount
    ? []
    : findExportRangeProblems(mode === "custom" ? state.exportCustomRanges : ranges, rowCount);

  els.exportSplitStatus.classList.toggle("error", problems.some((problem) => (
    problem.type === "empty" || problem.type === "invalid" || problem.type === "too-many"
  )));
  if (mode !== "none" && rowCount) {
    const base = `${summary.partCount.toLocaleString()} 个文件 · 覆盖 ${summary.coveredRows.toLocaleString()} / ${rowCount.toLocaleString()} 行`;
    els.exportSplitStatus.textContent = problems.length
      ? `${base}；${problems.map((problem) => problem.detail).join("；")}`
      : base;
  } else {
    els.exportSplitStatus.textContent = "";
  }

  const extension = format === "XLSX" ? "xlsx" : "csv";
  const base = `${getExportBaseName()}-filtered`;
  els.exportFilenamePreview.textContent = summary.partCount > 1
    ? `${base}_part1.${extension} … ${base}_part${summary.partCount}.${extension}`
    : `${base}.${extension}`;
  // 切不出任何范围时不允许导出，否则会静默产出 0 个文件
  els.exportCsvButton.disabled = !rowCount || !summary.partCount;
}

function closeExportPopover() {
  els.exportPopover.classList.remove("open");
  els.exportMenuButton.setAttribute("aria-expanded", "false");
}

function openExportPopover(anchor = els.exportMenuButton) {
  if (els.exportMenuButton.disabled) return;
  closeClipboardImportPopover();
  closeAddColumnPopover();
  closeConcatenateColumnPopover();
  closeColumnFilterMenu();
  closeRowFilterPopover();
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  // 视图行数会随筛选变化，每次打开都把越界的自定义范围裁回来；空列表先播一整段。
  const totalRows = state.viewIndices.length;
  state.exportCustomRanges = state.exportCustomRanges.length
    ? clampExportRanges(state.exportCustomRanges, totalRows)
    : (totalRows ? [{ start: 1, end: totalRows }] : []);
  updateExportPanel();
  els.exportPopover.classList.add("open");
  els.exportMenuButton.setAttribute("aria-expanded", "true");
  const rect = anchor.getBoundingClientRect();
  const width = els.exportPopover.offsetWidth || 360;
  const height = els.exportPopover.offsetHeight || 260;
  els.exportPopover.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
  els.exportPopover.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8))}px`;
  setPopoverTransformOrigin(els.exportPopover, rect);
  els.exportFormatSelect.focus();
}

// 范围是视图内行序号（1 起含两端），这里换成真正的 row index 批次。
// 拆分策略的唯一出口：导出管线只认"给我一批行号"，因此改这里就够了。
function getFilteredExportRowGroups() {
  if (!state.viewIndices.length) return [];
  const ranges = getExportSplitRanges();
  return ranges
    .map((range) => Array.from(state.viewIndices).slice(range.start - 1, range.end))
    .filter((group) => group.length);
}

async function exportFilteredCsv(rowIndexes = state.viewIndices, suffix = "", options = {}) {
  if (!state.rows.length) return;
  const visibleColumns = getVisibleColumnIndexes();
  const header = visibleColumns.map((col) => escapeCsv(state.headers[col])).join(",");
  if (isLargeDataMode()) {
    const indexes = Array.from(rowIndexes);
    const base = state.file?.name ? state.file.name.replace(/\.[^.]+$/, "") : "filtered";
    const filename = `${base}-filtered${suffix}.csv`;
    // 已经选好目录时直接在目录里建文件，不再为每一份弹保存对话框
    const target = options.directory
      ? { writable: await createDirectoryFileWritable(options.directory, filename), cancelled: false }
      : await openTextFileWritable(filename);
    if (target.cancelled) return false;
    if (!target.writable && Number(state.file?.size || 0) > LARGE_EXPENSIVE_OPERATION_MAX_BYTES) {
      throw new Error("当前浏览器不支持流式保存；为避免内存溢出，超过 128 MiB 的大文件不能回退为内存导出。请使用支持文件保存选择器的 Chromium 浏览器。");
    }
    const parts = target.writable ? null : [header];
    try {
      if (target.writable) await target.writable.write(`\ufeff${header}`);
      for (let start = 0; start < indexes.length; start += LARGE_EXPORT_BATCH_ROWS) {
        const rows = await getLargeDataRows(indexes.slice(start, start + LARGE_EXPORT_BATCH_ROWS));
        for (const row of rows) {
          const line = `\r\n${visibleColumns.map((col) => escapeCsv(row?.[col] ?? "")).join(",")}`;
          if (target.writable) await target.writable.write(line);
          else parts.push(line);
        }
        setProgress(Math.min(0.98, (start + rows.length) / Math.max(1, indexes.length)), `导出 CSV · ${Math.min(start + rows.length, indexes.length).toLocaleString()} / ${indexes.length.toLocaleString()} 行`);
      }
      if (target.writable) await target.writable.close();
      else await saveTextFile(filename, parts);
      setProgress(1, "CSV 导出完成");
      return true;
    } catch (error) {
      if (target.writable?.abort) await target.writable.abort().catch(() => {});
      throw error;
    }
  }
  const parts = [header];
  let chunk = [];
  for (const rowIndex of rowIndexes) {
    const row = state.rows[rowIndex];
    chunk.push("\r\n", visibleColumns.map((col) => escapeCsv(row[col] || "")).join(","));
    if (chunk.length >= 2000) {
      parts.push(chunk.join(""));
      chunk = [];
    }
  }
  if (chunk.length) parts.push(chunk.join(""));
  const base = state.file?.name ? state.file.name.replace(/\.[^.]+$/, "") : "filtered";
  const filename = `${base}-filtered${suffix}.csv`;
  if (options.directory) await saveTextFileToDirectory(options.directory, filename, parts);
  else await saveTextFile(filename, parts);
  return true;
}

function getFilteredExportMatrix(rowIndexes = state.viewIndices) {
  const visibleColumns = getVisibleColumnIndexes();
  const matrix = [visibleColumns.map((col) => state.headers[col])];
  for (const rowIndex of rowIndexes) {
    const row = state.rows[rowIndex];
    matrix.push(visibleColumns.map((col) => row[col] || ""));
  }
  return matrix;
}

async function exportFilteredXlsx(rowIndexes = state.viewIndices, suffix = "", options = {}) {
  if (!state.rows.length) return;
  if (isLargeDataMode() && !canRunLargeExpensiveOperation()) {
    throw new Error("大文件暂不支持 XLSX 导出；XLSX 必须在内存中构建完整工作簿，请改用流式 CSV 导出。");
  }
  let matrix;
  if (isLargeDataMode()) {
    const visibleColumns = getVisibleColumnIndexes();
    matrix = [visibleColumns.map((col) => state.headers[col])];
    const indexes = Array.from(rowIndexes);
    for (let start = 0; start < indexes.length; start += 500) {
      const rows = await getLargeDataRows(indexes.slice(start, start + 500));
      matrix.push(...rows.map((row) => visibleColumns.map((col) => row?.[col] || "")));
      setProgress(Math.min(0.94, (start + rows.length) / Math.max(1, indexes.length) * 0.94), "准备 XLSX 导出");
    }
  } else {
    matrix = getFilteredExportMatrix(rowIndexes);
  }
  const base = state.file?.name ? state.file.name.replace(/\.[^.]+$/, "") : "filtered";
  const buffer = await exportXlsxInWorker(matrix);
  const filename = `${base}-filtered${suffix}.xlsx`;
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (options.directory) await saveBinaryFileToDirectory(options.directory, filename, buffer, mime);
  else await saveBinaryFile(filename, buffer, mime);
  els.leftStatus.textContent = "已导出 XLSX 文件";
}

function exportXlsxInWorker(matrix) {
  return new Promise((resolve, reject) => {
    const worker = createExcelWorker();
    const token = Date.now();
    worker.onmessage = (event) => {
      const message = event.data || {};
      if (message.token !== token) return;
      worker.terminate();
      if (message.type === "export-complete") resolve(message.buffer);
      else reject(new Error(message.message || "XLSX 导出失败"));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("XLSX 导出 Worker 启动失败"));
    };
    worker.postMessage({ kind: "export-xlsx", token, matrix });
  });
}

async function exportFilteredTable() {
  try {
    const rowGroups = getFilteredExportRowGroups();
    if (!rowGroups.length) {
      els.leftStatus.textContent = "当前筛选结果为空，未导出文件";
      showToast("当前视图没有可导出的行", { tone: "error" });
      return;
    }
    // 多份导出先让用户选一次目录，避免每份都弹一次系统保存对话框
    const picked = rowGroups.length > 1 ? await pickExportDirectory() : { directory: null, cancelled: false };
    if (picked.cancelled) {
      els.leftStatus.textContent = "已取消导出";
      return;
    }
    const options = { directory: picked.directory };
    for (let partIndex = 0; partIndex < rowGroups.length; partIndex += 1) {
      const suffix = rowGroups.length > 1 ? `_part${partIndex + 1}` : "";
      if (els.exportFormatSelect.value === "xlsx") {
        await exportFilteredXlsx(rowGroups[partIndex], suffix, options);
      } else {
        const exported = await exportFilteredCsv(rowGroups[partIndex], suffix, options);
        if (exported === false) return;
      }
    }
    const exportedRows = rowGroups.reduce((total, group) => total + group.length, 0);
    const message = rowGroups.length > 1
      ? `已导出 ${rowGroups.length} 个拆分文件 · 共 ${exportedRows.toLocaleString()} 行`
      : `已导出 ${exportedRows.toLocaleString()} 行 ${els.exportFormatSelect.value.toUpperCase()}`;
    els.leftStatus.textContent = message;
    closeExportPopover();
    showToast(message);
  } catch (error) {
    els.leftStatus.textContent = `导出失败：${error.message}`;
    showToast(`导出失败：${error.message}`, { tone: "error" });
  }
}
