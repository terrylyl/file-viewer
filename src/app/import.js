// 手动指定优先于 .tsv 扩展名，扩展名优先于探测。CSV 仍可能用分号等分隔符。
function getCsvImportOptions(file) {
  const headerRow = Number.parseInt(els.headerRowInput.value, 10);
  return {
    delimiter: els.delimiterSelect.value || (/\.tsv$/i.test(file.name) ? "\t" : ""),
    headerRow: Number.isFinite(headerRow) && headerRow > 0 ? headerRow : 0,
    strict: els.strictCsvInput.checked,
  };
}

function setImportOverridesEnabled(enabled) {
  els.delimiterSelect.disabled = !enabled;
  els.headerRowInput.disabled = !enabled;
  els.strictCsvInput.disabled = !enabled;
}

// 记录路径只对 JSON 有意义，别的格式连控件都不出现
function setJsonPathOverrideEnabled(enabled) {
  els.jsonRecordsPathLabel.hidden = !enabled;
  els.jsonRecordsPathInput.disabled = !enabled;
}

// 换文件时必须清掉：上一份文件的手动分隔符静默套到新文件上比探测判错更难查。
// 「严格 CSV」不在此列——它和编码一样是使用者对解析方式的偏好，不是某个文件的属性。
function resetImportOverrides() {
  els.delimiterSelect.value = "";
  els.headerRowInput.value = "";
  els.jsonRecordsPathInput.value = "";
  els.jsonRecordsPathInput.placeholder = "自动";
}

function reimportWithOverrides() {
  const file = state.sourceTextFile;
  if (!file) return;
  if (!confirmDatasetReplacement()) return;
  parseTextFile(file, "CSV");
}

// 记录路径改了要重扫一遍原文件；大文件模式下原始 File 一直握在手里，不用重新选。
function reimportJsonWithRecordsPath() {
  const file = state.sourceJsonFile;
  if (!file) return;
  if (!confirmDatasetReplacement()) return;
  parseTextFile(file, "JSON");
}

function cancelActiveLoad() {
  if (!state.loadingWorker) return;
  beginLoad();
  setProgress(0, "已取消读取");
  els.emptyState.style.display = "grid";
  els.emptyState.querySelector("strong").textContent = "已取消读取";
  els.emptyState.querySelector("span").textContent = "可以重新选择文件";
}

async function parseLargeTextFile(file, fileKind) {
  const loadToken = beginLoad();
  const indexedLabel = fileKind === "JSON" ? "JSON" : "大文件";
  // 对象数组（JSON/JSONL）的索引按记录建，不随列数增长，容量上限比 CSV 高一档。
  const maxBytes = fileKind === "JSON" || fileKind === "JSONL"
    ? LARGE_OBJECT_ARRAY_FILE_MAX_BYTES
    : LARGE_TEXT_FILE_MAX_BYTES;
  if (file.size > maxBytes) {
    const message = `大文件模式当前上限为 ${formatBytes(maxBytes)}；请先拆分文件后重试`;
    setProgress(0, `${indexedLabel}解析失败：${message}`);
    els.emptyState.style.display = "grid";
    els.emptyState.querySelector("strong").textContent = "文件超过读取上限";
    els.emptyState.querySelector("span").textContent = message;
    return;
  }
  resetExcelWorkbook();
  setProgress(0.01, fileKind === "JSON" ? "准备 JSON 索引" : "准备大文件读取");
  els.cancelLoadButton.hidden = false;
  els.emptyState.style.display = "grid";
  els.emptyState.querySelector("strong").textContent = fileKind === "JSON" ? "正在解析 JSON" : "正在流式解析大文件";
  els.emptyState.querySelector("span").textContent = `${file.name} · 正在建立原文件偏移索引，不会复制完整文件`;
  let worker = null;
  let lastActivityAt = Date.now();
  const clearLoadWatchdog = () => {
    if (state.largeLoadWatchdog) window.clearInterval(state.largeLoadWatchdog);
    state.largeLoadWatchdog = 0;
  };
  const failLargeLoad = (message) => {
    if (!isCurrentLoad(loadToken)) return;
    clearLoadWatchdog();
    els.cancelLoadButton.hidden = true;
    state.loadingWorker = null;
    worker?.terminate();
    setProgress(0, `${indexedLabel}解析失败：${message}`);
    els.emptyState.querySelector("strong").textContent = `${indexedLabel}解析失败`;
    els.emptyState.querySelector("span").textContent = message;
  };
  try {
    worker = createLargeDataWorker();
  } catch (error) {
    failLargeLoad(error.message || "当前浏览器无法启动大文件 Worker");
    return;
  }
  state.loadingWorker = worker;
  state.largeLoadWatchdog = window.setInterval(() => {
    if (!isCurrentLoad(loadToken)) {
      clearLoadWatchdog();
      return;
    }
    const stalledFor = Date.now() - lastActivityAt;
    if (stalledFor >= LARGE_LOAD_STALL_FAILURE_MS) {
      failLargeLoad("超过 45 秒未收到读取进度，Worker 可能已因内存不足而停止");
      return;
    }
    if (stalledFor >= LARGE_LOAD_STALL_NOTICE_MS) {
      els.emptyState.querySelector("span").textContent = `${file.name} · 后台仍在处理超大单元格，可继续等待或取消读取`;
    }
  }, 3000);
  worker.onmessage = (event) => {
    if (!isCurrentLoad(loadToken)) return;
    const message = event.data || {};
    lastActivityAt = Date.now();
    if (message.type === "progress") {
      setProgress(message.progress, message.stage);
      return;
    }
    if (message.type === "loaded") {
      clearLoadWatchdog();
      els.cancelLoadButton.hidden = true;
      state.loadingWorker = null;
      setDataset({ ...message.result, largeWorker: worker });
      // 自动识别出来的路径回填成 placeholder：使用者要改的时候才知道从哪儿改起
      if (fileKind === "JSON") els.jsonRecordsPathInput.placeholder = message.result.file?.delimiter || "自动";
      els.leftStatus.textContent = `${indexedLabel}已就绪：${message.result.rowCount.toLocaleString()} 行；当前仅缓存视口附近的数据`;
      return;
    }
    if (message.type === "index-warning") {
      els.emptyState.querySelector("span").textContent = `${file.name} · ${message.message}`;
      showToast(message.message, { tone: "error", duration: 12000 });
      return;
    }
    if (message.type === "error") {
      failLargeLoad(message.message || "未知错误");
    }
  };
  worker.onerror = (event) => {
    event.preventDefault?.();
    failLargeLoad(event.message || "大文件 Worker 意外退出，可能是浏览器内存不足或文件读取失败");
  };
  worker.onmessageerror = () => failLargeLoad("大文件 Worker 返回的数据无法读取");
  worker.postMessage({
    kind: "load-large-file",
    file,
    fileKind,
    ...(fileKind === "CSV" ? getCsvImportOptions(file) : {}),
    recordsPath: fileKind === "JSON" ? els.jsonRecordsPathInput.value.trim() : "",
    encoding: els.encodingSelect.value,
  });
}

function applyExcelWorkerSheetResult(message, loadToken) {
  if (!isCurrentLoad(loadToken)) return;
  const result = message.result;
  if (!result) throw new Error("Excel Worker 未返回 Sheet 数据");
  updateSheetSelect(message.sheetNames || state.excelSheetNames, message.activeSheetName || result.file?.delimiter || "");
  setDataset(result);
}

function requestExcelWorkerSheet(sheetName, startedAt = Date.now(), loadToken = state.loadToken) {
  if (!state.excelWorker || !sheetName || !isCurrentLoad(loadToken)) return false;
  setProgress(0.58, `Worker 转换 Sheet：${sheetName}`);
  updateSheetSelect(state.excelSheetNames, sheetName);
  state.excelWorker.postMessage({
    kind: "load-sheet",
    token: loadToken,
    sheetName,
    startedAt,
  });
  return true;
}

function loadExcelSheet(sheetName, startedAt = Date.now(), loadToken = state.loadToken) {
  if (!sheetName) return;
  if (!isCurrentLoad(loadToken)) return;
  if (state.excelWorker && requestExcelWorkerSheet(sheetName, startedAt, loadToken)) return;
  setProgress(0, "Excel Sheet Worker 不可用");
}

async function parseTextFile(file, fileKind) {
  if (fileKind === "JSON" || file.size >= LARGE_TEXT_FILE_THRESHOLD) {
    return parseLargeTextFile(file, fileKind);
  }
  const loadToken = beginLoad();
  const isJsonl = fileKind === "JSONL";
  const failureTitle = isJsonl ? "JSONL 解析失败" : "解析失败";
  resetExcelWorkbook();
  setProgress(0.02, isJsonl ? "读取 JSONL 文件" : "读取文件");
  els.emptyState.style.display = "grid";
  els.emptyState.querySelector("strong").textContent = isJsonl ? "正在解析 JSONL" : "正在解析";
  els.emptyState.querySelector("span").textContent = file.name;

  let worker = null;
  const releaseWorker = () => {
    if (!worker) return;
    worker.terminate();
    state.loadingWorker = null;
  };
  const fail = (message) => {
    if (!isCurrentLoad(loadToken) || (worker && worker !== state.loadingWorker)) return;
    releaseWorker();
    setProgress(0, `${failureTitle}：${message}`);
    els.emptyState.querySelector("strong").textContent = failureTitle;
    els.emptyState.querySelector("span").textContent = message;
  };
  try {
    const buffer = await file.arrayBuffer();
    if (!isCurrentLoad(loadToken)) return;

    worker = createCsvWorker();
    state.loadingWorker = worker;
    worker.onmessage = (event) => {
      if (!isCurrentLoad(loadToken) || worker !== state.loadingWorker) return;
      const message = event.data || {};
      if (message.type === "progress") {
        setProgress(message.progress, message.stage);
      } else if (message.type === "complete") {
        releaseWorker();
        setDataset(message.result);
      } else if (message.type === "error") {
        fail(message.message);
      }
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      fail(event.message || "解析 Worker 意外退出");
    };
    worker.onmessageerror = () => fail("解析 Worker 返回的数据无法读取");
    worker.postMessage({
      kind: isJsonl ? "parse-jsonl" : "parse-csv",
      fileName: file.name,
      fileSize: file.size,
      fileLastModified: file.lastModified,
      encoding: els.encodingSelect.value,
      ...(isJsonl ? {} : getCsvImportOptions(file)),
      buffer,
    }, [buffer]);
  } catch (error) {
    fail(error.message);
  }
}

async function startExcelWorkerParse(file, loadToken, startedAt) {
  if (!window.Worker) return false;
  try {
    const buffer = await file.arrayBuffer();
    if (!isCurrentLoad(loadToken)) return true;
    const worker = createExcelWorker();
    state.excelWorker = worker;
    worker.onmessage = async (event) => {
      if (worker !== state.excelWorker || !isCurrentLoad(loadToken)) return;
      const message = event.data || {};
      if (message.token !== loadToken) return;
      if (message.type === "sheet-complete") {
        state.excelSheetNames = message.sheetNames || [];
        state.activeSheetName = message.activeSheetName || "";
        applyExcelWorkerSheetResult(message, loadToken);
        return;
      }
      if (message.type === "error") {
        worker.terminate();
        if (state.excelWorker === worker) state.excelWorker = null;
        setProgress(0, `Excel 解析失败：${message.message}`);
        els.emptyState.style.display = "grid";
        els.emptyState.querySelector("strong").textContent = "Excel 解析失败";
        els.emptyState.querySelector("span").textContent = message.message;
        await offerXlsxCsvConversion(file, loadToken);
      }
    };
    setProgress(0.18, "Worker 读取 Excel");
    worker.postMessage(
      {
        kind: "load-workbook",
        token: loadToken,
        startedAt,
        file: { name: file.name, size: file.size, lastModified: file.lastModified },
        buffer,
      },
      [buffer],
    );
    return true;
  } catch (error) {
    return false;
  }
}

async function parseExcelFile(file) {
  const loadToken = beginLoad();
  const startedAt = Date.now();
  setProgress(0.05, "加载 Excel 解析器");
  try {
    resetExcelWorkbook();
    assertExcelFileWithinSafeLimit(file);
    setProgress(0.08, "检查 Excel 压缩结构");
    await assertExcelSharedStringsWithinSafeLimit(file);
    if (!isCurrentLoad(loadToken)) return;
    if (await startExcelWorkerParse(file, loadToken, startedAt)) return;
    throw new Error("当前浏览器无法启动隔离的 Excel Worker");
  } catch (error) {
    if (!isCurrentLoad(loadToken)) return;
    setProgress(0, `Excel 解析失败：${error.message}`);
    els.emptyState.style.display = "grid";
    els.emptyState.querySelector("strong").textContent = "Excel 解析失败";
    els.emptyState.querySelector("span").textContent = error.message;
    await offerXlsxCsvConversion(file, loadToken);
  }
}

function openClipboardImportPopover(anchor) {
  if (state.headers.length || state.rows.length) {
    els.leftStatus.textContent = "已载入数据；如需从剪贴板导入，请刷新页面";
    return;
  }
  els.clipboardFirstRowHeaderInput.checked = true;
  const rect = anchor.getBoundingClientRect();
  els.columnsPopover.classList.remove("open");
  els.columnsButton.setAttribute("aria-expanded", "false");
  closeAddColumnPopover();
  closeConcatenateColumnPopover();
  columnFilterMenu.close();
  closeContextMenu();
  els.clipboardImportPopover.classList.add("open");
  els.clipboardImportButton.setAttribute("aria-expanded", "true");
  placeAnchoredPopover(els.clipboardImportPopover, rect);
  els.confirmClipboardImportButton.focus();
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

async function openFileWithPicker() {
  if (!window.showOpenFilePicker) {
    els.fileInput.click();
    return;
  }
  try {
    const [handle] = await window.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: "Table files",
          accept: {
            "text/csv": [".csv", ".tsv", ".txt"],
            "application/json": [".json"],
            "application/x-ndjson": [".jsonl"],
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
            "application/vnd.ms-excel": [".xls"],
          },
        },
      ],
    });
    if (!handle) return;
    const file = await handle.getFile();
    handleFiles([file], handle);
  } catch (error) {
    if (!error || error.name !== "AbortError") {
      els.fileInput.click();
    }
  }
}

function handleFiles(files, sourceFileHandle = null) {
  const file = files && files[0];
  if (!file) return;
  if (!confirmDatasetReplacement()) {
    if (els.fileInput) els.fileInput.value = "";
    return;
  }
  let fileKind = "CSV";
  if (/\.xlsx?$/i.test(file.name)) fileKind = "Excel";
  else if (/\.json$/i.test(file.name)) fileKind = "JSON";
  else if (/\.jsonl$/i.test(file.name)) fileKind = "JSONL";
  els.fileHint.textContent = file.name;
  els.fileHint.title = file.name;
  state.sourceFileHandle = sourceFileHandle;
  els.searchInput.value = "";
  els.detailSearchInput.value = "";
  els.modalSearchInput.value = "";
  closeClipboardImportPopover();
  // 手动分隔符/表头行只对上一份文件成立，换文件一律回到自动
  resetImportOverrides();
  state.sourceTextFile = fileKind === "CSV" ? file : null;
  state.sourceJsonFile = fileKind === "JSON" ? file : null;
  setImportOverridesEnabled(fileKind === "CSV");
  setJsonPathOverrideEnabled(fileKind === "JSON");
  if (fileKind === "Excel") parseExcelFile(file);
  else parseTextFile(file, fileKind);
}
