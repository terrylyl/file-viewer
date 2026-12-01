const PREVIEW_LIMIT = 500;
const DETAIL_CHUNK = 100000;
const MODAL_CHUNK = 100000;
const EXCEL_SAFE_READ_MAX_BYTES = 80 * 1024 * 1024;
const EXCEL_SHARED_STRINGS_MAX_BYTES = 120 * 1024 * 1024;
const EXCEL_CELL_META_SCAN_MAX_CELLS = 200000;
const LARGE_TEXT_FILE_THRESHOLD = 24 * 1024 * 1024;
// 字节偏移索引全部存在 Uint32Array 里，超过 4 GiB 的偏移会静默回绕成错误数据，
// 所以任何上限都必须留在 4 GiB 以内——这是硬边界，不是保守取值。
// 真正决定 CSV 能不能打开的是单元格数量而不是字节数（索引按 cell 建），
// 那一道由 Worker 里的 LARGE_INDEX_MAX_CELLS 在扫描前估算拦截。
const LARGE_TEXT_FILE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
// CSV 的偏移索引按 cell 建（约 18 字节/cell），窄表多行时内存随 cell 数增长，500 MiB 是它的实测上限。
// JSON/JSONL 按记录建索引（8 字节/记录），同样字节数下索引小两个数量级，因此单独放宽。
const LARGE_OBJECT_ARRAY_FILE_MAX_BYTES = 1024 * 1024 * 1024;
const LARGE_PREVIEW_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const LARGE_CELL_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const LARGE_FULL_ROW_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const LARGE_EXPENSIVE_OPERATION_MAX_BYTES = 128 * 1024 * 1024;
const LARGE_LOAD_STALL_NOTICE_MS = 15000;
const LARGE_LOAD_STALL_FAILURE_MS = 45000;
const LARGE_CLIPBOARD_MAX_ROWS = 20;
const ROW_HEIGHT = 34;
const WRAP_ROW_HEIGHT = 180;
const HEADER_HEIGHT = 38;
const ROW_NUMBER_WIDTH = 64;
const DEFAULT_COL_WIDTH = 180;
const MIN_COL_WIDTH = 80;
const MAX_COL_WIDTH = 720;
const MIN_MODAL_PANE_WIDTH = 220;
const MIN_MODAL_WIDTH = 720;
const MIN_MODAL_HEIGHT = 420;
const MODAL_VIEWPORT_MARGIN = 44;
const DETAIL_PANEL_WIDTH_STORAGE_KEY = "file-viewer.detailPanelWidth.v1";
const MIN_DETAIL_PANEL_WIDTH = 300;
const MAX_DETAIL_PANEL_WIDTH = 720;
const DETAIL_PANEL_WIDTH_STEP = 24;
const CONCATENATE_SCHEMES_STORAGE_KEY = "file-viewer.concatenateSchemes.v1";
const MAX_CONCATENATE_SCHEMES = 20;
const MAX_EDIT_HISTORY = 1000;
const MAX_CELL_RENDER_CACHE = 3000;
const ROW_CHUNK_SIZE = 5000;
const COLUMN_UNIQUE_WORKER_THRESHOLD = 10000;
const RECOVERY_DRAFT_SESSION_PREFIX = "file-viewer.recoveryDraft.v1:";
const RECOVERY_DRAFT_DATABASE = "file-viewer-recovery";
const RECOVERY_DRAFT_STORE = "drafts";
const RECOVERY_DRAFT_SAVE_DELAY = 300;
const MANUAL_HIGHLIGHT_COLORS = new Set(["yellow", "blue", "pink"]);
const MODAL_FORMAT_LABELS = {
  plain: "纯文本",
  markdown: "Markdown",
  json: "JSON",
  html: "HTML",
  code: "代码",
};
const els = {
  appRoot: document.getElementById("appRoot"),
  dropZone: document.getElementById("dropZone"),
  fileInput: document.getElementById("fileInput"),
  chooseFileButton: document.getElementById("chooseFileButton"),
  emptyChooseFileButton: document.getElementById("emptyChooseFileButton"),
  emptyClipboardImportButton: document.getElementById("emptyClipboardImportButton"),
  clipboardImportButton: document.getElementById("clipboardImportButton"),
  clipboardImportPopover: document.getElementById("clipboardImportPopover"),
  clipboardFirstRowHeaderInput: document.getElementById("clipboardFirstRowHeaderInput"),
  cancelClipboardImportButton: document.getElementById("cancelClipboardImportButton"),
  confirmClipboardImportButton: document.getElementById("confirmClipboardImportButton"),
  fileHint: document.getElementById("fileHint"),
  fileStats: document.getElementById("fileStats"),
  toolbar: document.getElementById("toolbar"),
  mobileToolsButton: document.getElementById("mobileToolsButton"),
  encodingSelect: document.getElementById("encodingSelect"),
  delimiterSelect: document.getElementById("delimiterSelect"),
  headerRowInput: document.getElementById("headerRowInput"),
  strictCsvInput: document.getElementById("strictCsvInput"),
  jsonRecordsPathLabel: document.getElementById("jsonRecordsPathLabel"),
  jsonRecordsPathInput: document.getElementById("jsonRecordsPathInput"),
  sheetSelectLabel: document.getElementById("sheetSelectLabel"),
  sheetSelect: document.getElementById("sheetSelect"),
  searchInput: document.getElementById("searchInput"),
  searchColumnSelect: document.getElementById("searchColumnSelect"),
  caseSensitiveInput: document.getElementById("caseSensitiveInput"),
  matchedOnlyInput: document.getElementById("matchedOnlyInput"),
  wrapCellsInput: document.getElementById("wrapCellsInput"),
  clearSearchButton: document.getElementById("clearSearchButton"),
  filteredRowStats: document.getElementById("filteredRowStats"),
  activeFilterBar: document.getElementById("activeFilterBar"),
  activeFilterChips: document.getElementById("activeFilterChips"),
  clearActiveFiltersButton: document.getElementById("clearActiveFiltersButton"),
  columnsButton: document.getElementById("columnsButton"),
  addColumnButton: document.getElementById("addColumnButton"),
  concatenateColumnButton: document.getElementById("concatenateColumnButton"),
  rowFilterButton: document.getElementById("rowFilterButton"),
  rowFilterPopover: document.getElementById("rowFilterPopover"),
  closeRowFilterPopoverButton: document.getElementById("closeRowFilterPopoverButton"),
  rowFilterModeSelect: document.getElementById("rowFilterModeSelect"),
  rowFilterCountLabel: document.getElementById("rowFilterCountLabel"),
  rowFilterCountInput: document.getElementById("rowFilterCountInput"),
  rowFilterRangeFields: document.getElementById("rowFilterRangeFields"),
  rowFilterStartInput: document.getElementById("rowFilterStartInput"),
  rowFilterEndInput: document.getElementById("rowFilterEndInput"),
  rowFilterStatus: document.getElementById("rowFilterStatus"),
  clearRowFilterButton: document.getElementById("clearRowFilterButton"),
  applyRowFilterButton: document.getElementById("applyRowFilterButton"),
  clearAllFiltersButton: document.getElementById("clearAllFiltersButton"),
  exportCsvButton: document.getElementById("exportCsvButton"),
  exportMenuButton: document.getElementById("exportMenuButton"),
  exportPopover: document.getElementById("exportPopover"),
  closeExportPopoverButton: document.getElementById("closeExportPopoverButton"),
  exportSummary: document.getElementById("exportSummary"),
  exportFilenamePreview: document.getElementById("exportFilenamePreview"),
  exportFormatSelect: document.getElementById("exportFormatSelect"),
  exportSplitModeSelect: document.getElementById("exportSplitModeSelect"),
  exportSplitCountLabel: document.getElementById("exportSplitCountLabel"),
  exportSplitCountInput: document.getElementById("exportSplitCountInput"),
  exportSplitRowsLabel: document.getElementById("exportSplitRowsLabel"),
  exportSplitRowsInput: document.getElementById("exportSplitRowsInput"),
  exportSplitSizeLabel: document.getElementById("exportSplitSizeLabel"),
  exportSplitSizeInput: document.getElementById("exportSplitSizeInput"),
  exportSplitPanel: document.getElementById("exportSplitPanel"),
  exportSplitCut: document.getElementById("exportSplitCut"),
  exportSplitCutInput: document.getElementById("exportSplitCutInput"),
  exportSplitCutButton: document.getElementById("exportSplitCutButton"),
  exportSplitFill: document.getElementById("exportSplitFill"),
  exportFillEvenButton: document.getElementById("exportFillEvenButton"),
  exportFillRowsButton: document.getElementById("exportFillRowsButton"),
  exportFillSizeButton: document.getElementById("exportFillSizeButton"),
  exportRepairRangesButton: document.getElementById("exportRepairRangesButton"),
  exportSplitRanges: document.getElementById("exportSplitRanges"),
  exportAddRangeButton: document.getElementById("exportAddRangeButton"),
  exportSplitStatus: document.getElementById("exportSplitStatus"),
  gridViewport: document.getElementById("gridViewport"),
  gridCanvas: document.getElementById("gridCanvas"),
  headerRow: document.getElementById("headerRow"),
  rowLayer: document.getElementById("rowLayer"),
  emptyState: document.getElementById("emptyState"),
  selectionToolbar: document.getElementById("selectionToolbar"),
  selectionToolbarStatus: document.getElementById("selectionToolbarStatus"),
  selectionCopyButton: document.getElementById("selectionCopyButton"),
  selectionEditButton: document.getElementById("selectionEditButton"),
  selectionHighlightButton: document.getElementById("selectionHighlightButton"),
  selectionOpenButton: document.getElementById("selectionOpenButton"),
  selectionExcludeButton: document.getElementById("selectionExcludeButton"),
  mainLayout: document.getElementById("mainLayout"),
  detailResizeHandle: document.getElementById("detailResizeHandle"),
  detailPanel: document.getElementById("detailPanel"),
  restoreDetailButton: document.getElementById("restoreDetailButton"),
  toggleDetailButton: document.getElementById("toggleDetailButton"),
  detailPanelTitle: document.getElementById("detailPanelTitle"),
  cellDetailModeButton: document.getElementById("cellDetailModeButton"),
  columnProfileModeButton: document.getElementById("columnProfileModeButton"),
  cellDetailView: document.getElementById("cellDetailView"),
  columnProfileView: document.getElementById("columnProfileView"),
  columnProfileTitle: document.getElementById("columnProfileTitle"),
  columnProfileType: document.getElementById("columnProfileType"),
  columnProfileContent: document.getElementById("columnProfileContent"),
  columnProfileStatus: document.getElementById("columnProfileStatus"),
  refreshColumnProfileButton: document.getElementById("refreshColumnProfileButton"),
  detailMeta: document.getElementById("detailMeta"),
  editedCellCount: document.getElementById("editedCellCount"),
  undoLastActionButton: document.getElementById("undoLastActionButton"),
  redoLastActionButton: document.getElementById("redoLastActionButton"),
  detailSearchInput: document.getElementById("detailSearchInput"),
  copyCellButton: document.getElementById("copyCellButton"),
  editCellButton: document.getElementById("editCellButton"),
  saveCellEditButton: document.getElementById("saveCellEditButton"),
  cancelCellEditButton: document.getElementById("cancelCellEditButton"),
  highlightMenu: document.getElementById("highlightMenu"),
  highlightMenuButton: document.getElementById("highlightMenuButton"),
  highlightPopover: document.getElementById("highlightPopover"),
  highlightYellowOption: document.getElementById("highlightYellowOption"),
  highlightBlueOption: document.getElementById("highlightBlueOption"),
  highlightPinkOption: document.getElementById("highlightPinkOption"),
  clearHighlightOption: document.getElementById("clearHighlightOption"),
  openModalButton: document.getElementById("openModalButton"),
  monoInput: document.getElementById("monoInput"),
  detailContent: document.getElementById("detailContent"),
  detailStatus: document.getElementById("detailStatus"),
  loadMoreDetailButton: document.getElementById("loadMoreDetailButton"),
  leftStatus: document.getElementById("leftStatus"),
  rightStatus: document.getElementById("rightStatus"),
  progressBar: document.getElementById("progressBar"),
  cancelLoadButton: document.getElementById("cancelLoadButton"),
  xlsxConvertActions: document.getElementById("xlsxConvertActions"),
  xlsxConvertSheetSelect: document.getElementById("xlsxConvertSheetSelect"),
  xlsxConvertCsvButton: document.getElementById("xlsxConvertCsvButton"),
  xlsxConvertStatus: document.getElementById("xlsxConvertStatus"),
  columnsPopover: document.getElementById("columnsPopover"),
  columnOverview: document.getElementById("columnOverview"),
  columnList: document.getElementById("columnList"),
  showAllColumnsButton: document.getElementById("showAllColumnsButton"),
  hideAllColumnsButton: document.getElementById("hideAllColumnsButton"),
  addColumnPopover: document.getElementById("addColumnPopover"),
  newColumnNameInput: document.getElementById("newColumnNameInput"),
  newColumnModeSelect: document.getElementById("newColumnModeSelect"),
  copyColumnSelect: document.getElementById("copyColumnSelect"),
  constantColumnValueLabel: document.getElementById("constantColumnValueLabel"),
  constantColumnValueInput: document.getElementById("constantColumnValueInput"),
  cancelAddColumnButton: document.getElementById("cancelAddColumnButton"),
  confirmAddColumnButton: document.getElementById("confirmAddColumnButton"),
  concatenateColumnPopover: document.getElementById("concatenateColumnPopover"),
  concatenateSchemeSelect: document.getElementById("concatenateSchemeSelect"),
  applyConcatenateSchemeButton: document.getElementById("applyConcatenateSchemeButton"),
  concatenateColumnNameInput: document.getElementById("concatenateColumnNameInput"),
  concatenateRows: document.getElementById("concatenateRows"),
  addConcatenateRowButton: document.getElementById("addConcatenateRowButton"),
  cancelConcatenateColumnButton: document.getElementById("cancelConcatenateColumnButton"),
  confirmConcatenateColumnButton: document.getElementById("confirmConcatenateColumnButton"),
  concatenateValidationStatus: document.getElementById("concatenateValidationStatus"),
  columnFilterBackdrop: document.getElementById("columnFilterBackdrop"),
  columnFilterPopover: document.getElementById("columnFilterPopover"),
  columnFilterTitle: document.getElementById("columnFilterTitle"),
  renameColumnInput: document.getElementById("renameColumnInput"),
  renameColumnButton: document.getElementById("renameColumnButton"),
  restoreColumnNameButton: document.getElementById("restoreColumnNameButton"),
  viewColumnProfileButton: document.getElementById("viewColumnProfileButton"),
  filterSortAscButton: document.getElementById("filterSortAscButton"),
  filterSortDescButton: document.getElementById("filterSortDescButton"),
  columnFilterSearchInput: document.getElementById("columnFilterSearchInput"),
  columnConditionOperatorSelect: document.getElementById("columnConditionOperatorSelect"),
  columnConditionValueInput: document.getElementById("columnConditionValueInput"),
  columnConditionValueLabelText: document.getElementById("columnConditionValueLabelText"),
  columnConditionHint: document.getElementById("columnConditionHint"),
  clearColumnFilterButton: document.getElementById("clearColumnFilterButton"),
  closeColumnFilterButton: document.getElementById("closeColumnFilterButton"),
  selectAllFilterValuesButton: document.getElementById("selectAllFilterValuesButton"),
  selectNoFilterValuesButton: document.getElementById("selectNoFilterValuesButton"),
  hideFilteredRowsButton: document.getElementById("hideFilteredRowsButton"),
  showHiddenRowsButton: document.getElementById("showHiddenRowsButton"),
  deleteCustomColumnButton: document.getElementById("deleteCustomColumnButton"),
  columnFilterSummary: document.getElementById("columnFilterSummary"),
  columnFilterValues: document.getElementById("columnFilterValues"),
  contextMenu: document.getElementById("contextMenu"),
  commandPaletteBackdrop: document.getElementById("commandPaletteBackdrop"),
  commandPaletteInput: document.getElementById("commandPaletteInput"),
  commandPaletteList: document.getElementById("commandPaletteList"),
  shortcutHelpBackdrop: document.getElementById("shortcutHelpBackdrop"),
  closeShortcutHelpButton: document.getElementById("closeShortcutHelpButton"),
  recoveryDraftBackdrop: document.getElementById("recoveryDraftBackdrop"),
  recoveryDraftSummary: document.getElementById("recoveryDraftSummary"),
  discardRecoveryDraftButton: document.getElementById("discardRecoveryDraftButton"),
  restoreRecoveryDraftButton: document.getElementById("restoreRecoveryDraftButton"),
  toastRegion: document.getElementById("toastRegion"),
  modalBackdrop: document.getElementById("modalBackdrop"),
  modalTitle: document.getElementById("modalTitle"),
  closeModalButton: document.getElementById("closeModalButton"),
  modalSearchInput: document.getElementById("modalSearchInput"),
  modalFormatSelect: document.getElementById("modalFormatSelect"),
  copyModalButton: document.getElementById("copyModalButton"),
  modalMonoInput: document.getElementById("modalMonoInput"),
  modalViewer: document.getElementById("modalViewer"),
  modalSplitHandle: document.getElementById("modalSplitHandle"),
  modalResizeHandle: document.getElementById("modalResizeHandle"),
  modalContent: document.getElementById("modalContent"),
  modalParsedContent: document.getElementById("modalParsedContent"),
  modalDetectedFormat: document.getElementById("modalDetectedFormat"),
  modalStatus: document.getElementById("modalStatus"),
  loadMoreModalButton: document.getElementById("loadMoreModalButton"),
};

const state = {
  headers: [],
  originalHeaders: [],
  rows: [],
  rowChunks: [],
  issues: { inconsistentRows: [], sparseRows: [], longFields: [], duplicateColumns: [] },
  cellMeta: new Map(),
  excelSheetNames: [],
  xlsxConversion: null,
  activeSheetName: "",
  loadToken: 0,
  file: null,
  sourceFileHandle: null,
  // 探测判错时要能手动重来，所以留着原始 File；只对文本表格路径有意义。
  sourceTextFile: null,
  sourceJsonFile: null,
  viewIndices: [],
  rowPositionMap: new Map(),
  largeRowPositionMemo: new Map(),
  matchedRows: new Set(),
  visibleColumns: [],
  columnOrder: [],
  columnWidths: [],
  columnFilters: {},
  duplicateFilters: new Set(),
  rowWindow: { mode: "all" },
  columnValueCache: new Map(),
  columnValueTruncated: new Set(),
  columnValuePending: new Set(),
  columnValueTokens: new Map(),
  columnValueTokenCounter: 0,
  columnProfileCache: new Map(),
  columnProfilePending: new Set(),
  columnProfileTokens: new Map(),
  columnProfileTokenCounter: 0,
  detailMode: "cell",
  profileColumnIndex: -1,
  customColumns: new Set(),
  columnFilterMenu: { columnIndex: -1, query: "" },
  concatenateColumnItems: [],
  concatenateSchemes: [],
  concatenateDragIndex: -1,
  hiddenRows: new Set(),
  dragColumn: null,
  wrapCells: false,
  sort: { column: -1, direction: "none" },
  selected: null,
  cellEdit: null,
  editedCells: new Map(),
  datasetRecoveryKey: "",
  pendingRecoveryDraft: null,
  recoveryDraftSaveTimer: 0,
  recoveryDraftCheckToken: 0,
  hasBeforeUnloadGuard: false,
  manualHighlights: new Map(),
  undoStack: [],
  redoStack: [],
  selectionAnchor: null,
  selectionRange: null,
  selectionDrag: null,
  detailVisibleChars: DETAIL_CHUNK,
  detailVisibleStart: 0,
  modalVisibleChars: MODAL_CHUNK,
  modalVisibleStart: 0,
  modalCell: null,
  modalSplitResize: null,
  modalResize: null,
  // 自定义拆分范围（视图内行序号，1 起含两端）。只有"自定义范围"模式读它，
  // 其余模式每次按参数重新规划，避免两份状态互相打架。
  exportCustomRanges: [],
  // 最近一次 pointerdown 的落点。click 的 target 是 mousedown/mouseup 目标的最近
  // 共同祖先，只看它会把"在弹层里划选文字然后拖出去松手"误判成"点了弹层外面"。
  lastPointerDownTarget: null,
  loadingWorker: null,
  largeLoadWatchdog: 0,
  largeDataWorker: null,
  largeData: null,
  excelWorker: null,
  queryWorker: null,
  queryToken: 0,
  queryRowsVersion: 0,
  queryWorkerReadyVersion: 0,
  queryWorkerDirty: false,
  resize: null,
  detailResize: null,
  resizeFrame: 0,
  pendingResizePoint: null,
  commandPaletteIndex: 0,
  commandPaletteCommands: [],
  renderQueued: false,
  headerDirty: true,
  cellVersions: new Map(),
  cellRenderCache: new Map(),
};

const dialogReturnFocus = new WeakMap();
const concatenateMotionIds = new WeakMap();
let workspaceRevealTimer = 0;
let concatenateMotionId = 0;

function createInlineWorker(scriptId) {
  const source = document.getElementById(scriptId).textContent;
  const blob = new Blob([source], { type: "text/javascript" });
  const workerUrl = URL.createObjectURL(blob);
  const worker = new Worker(workerUrl);
  URL.revokeObjectURL(workerUrl);
  return worker;
}

function createCsvWorker() {
  return createInlineWorker("csv-worker-source");
}

function createQueryWorker() {
  return createInlineWorker("query-worker-source");
}

function createLargeDataWorker() {
  return createInlineWorker("large-data-worker-source");
}

function createExcelWorker() {
  return createInlineWorker("excel-worker-source");
}

function beginLoad() {
  state.loadToken += 1;
  if (state.largeLoadWatchdog) window.clearInterval(state.largeLoadWatchdog);
  state.largeLoadWatchdog = 0;
  if (state.loadingWorker) state.loadingWorker.terminate();
  state.loadingWorker = null;
  if (state.largeDataWorker) state.largeDataWorker.terminate();
  state.largeDataWorker = null;
  state.largeData = null;
  els.cancelLoadButton.hidden = true;
  terminateQueryWorker();
  resetXlsxConversionOffer();
  return state.loadToken;
}

function isCurrentLoad(loadToken) {
  return loadToken === state.loadToken;
}
