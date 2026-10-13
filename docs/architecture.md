# File Viewer Architecture

本文档记录 `file-viewer` 当前单页应用架构，重点说明主要模块、数据流、状态边界、Worker 同步、缓存失效规则，以及后续新增功能时需要注意的维护约束。

当前应用仍以构建后的 `index.html` 为唯一运行入口。开发态源码位于 `src/`，`scripts/build-single-html.mjs` 会将模板、样式、主线程逻辑、共享纯函数，以及 CSV/JSONL、查询、大文件、Excel Worker 源码内联到单页产物中。

## Runtime Shape

```text
Browser
├─ index.html
│  ├─ HTML markup
│  ├─ CSS
│  ├─ <script id="csv-worker-source" type="text/plain">
│  ├─ <script id="query-worker-source" type="text/plain">
│  ├─ <script id="large-data-worker-source" type="text/plain">
│  ├─ <script id="excel-worker-source" type="text/plain">
│  └─ main application script
└─ Blob Workers

Build input
└─ vendor/xlsx.full.min.js (SheetJS 0.18.5, SHA-256 verified, embedded only in the Excel Worker)
```

Local serving is done by `scripts/serve.mjs`; static file access is enough for normal use. The generated document includes a restrictive CSP: no runtime network connection, an exact hash for the main application script, and Blob Workers only.

## Source Map

- `index.template.html`: single-page shell with inline placeholders.
- `src/app/state.js`: constants, DOM references, mutable application state, Worker factories, and load tokens.
- `src/app/row-store.js`: the chunked and large-file row facades, and the mode-aware reads (`getDataRow`, `getDisplayRow`, `getDataCellValue`).
- `src/app/large-data.js`: large-file caches, on-demand cell/row/preview requests, and the large-data Worker message handler.
- `src/app/file-io.js`: downloads, File System Access saves, progress, toasts, and small formatting helpers.
- `src/app/xlsx-zip.js`: reads the XLSX container without SheetJS — size limits and the XLSX-to-CSV conversion fallback.
- `src/app/dialogs.js`: managed dialog open/close, focus trapping, and outside-interaction detection.
- `src/app/filtering.js`: column-filter state, unique values, hidden rows, the row window, and the active-filter UI.
- `src/app/view-query.js`: view recomputation — builds the request, drives the query Worker, falls back to the main thread, applies the result.
- `src/app/profile.js`: column-profile requests, cache rendering, detail-panel mode switching, and profile filter actions.
- `src/app/table.js`: cell rendering, selection, and virtualized grid rendering.
- `src/app/resize.js`: column, modal, and detail-panel resize interactions.
- `src/app/editing.js`: cell writes, edit tracking, undo/redo history, highlights, and the detail and modal views.
- `src/app/recovery-draft.js`: local edit-recovery drafts and the leave-page guard.
- `src/app/clipboard.js`: copying selections, clipboard import, and pasting into custom columns.
- `src/app/content-preview.js`: JSON, Markdown, HTML, and code previews for the modal viewer.
- `src/app/columns.js`: column filter popovers, column overview, derived/concatenated columns, rename, and deletion.
- `src/app/import.js`: dataset setup and CSV, JSON, JSONL, and Excel import orchestration.
- `src/app/export.js`: filtered CSV/XLSX export and split-range planning UI.
- `src/app/main.js`: command palette, workspace shortcuts, event wiring, and application startup.
- `src/shared/*.js`: pure helpers reused by the main thread and Worker sources. `export-split.js` is the exception that only reaches the main thread — the build composes each target from the shared modules it actually needs, and no Worker plans export ranges.
- `src/workers/*.js`: CSV/JSONL parsing, query/filtering/sorting, original-file offset-indexed large-text data, and Excel parsing Worker logic.
- `vendor/xlsx.full.min.js`: reviewed, pinned SheetJS build input; it is integrity-checked before being inlined into the generated Excel Worker.
- `src/styles.css`: application styling.
- `index.html`: generated single-file distribution artifact.
- `scripts/build-single-html.mjs`: inlines source files into `index.html`.
- `scripts/serve.mjs`: zero-dependency static server.
- `tests/csv-worker-core.test.mjs`: extracts `csv-worker-source` from `index.html` and tests parser behavior.
- `tests/query-worker-filter.test.mjs`: validates query Worker filtering behavior.
- `tests/shared-core.test.mjs`: validates shared pure helpers directly.
- `tests/large-data-worker.test.mjs`: indexing, encoding detection, and on-demand read behavior for the large-file Worker.
- `tests/app-large-data-state.test.mjs`: runs selected main-thread functions against stubs — large-file draft restore and column-scan pending release.
- `tests/rfc4180-conformance.test.mjs`: RFC 4180 corpus run through both parsing paths, plus the documented deviations.
- `tests/csv-differential-fuzz.test.mjs`: randomly generated *well-formed* CSV compared field by field against a strict RFC 4180 reference.
- `tests/csv-path-parity.test.mjs`: 44 hand-written shapes compared item by item across the two parsing paths.
- `tests/csv-path-parity-fuzz.test.mjs`: randomly generated *malformed* CSV compared across the two paths. The fixed shapes and the well-formed fuzzer leave a gap exactly where the paths diverge most easily — malformed content combined with repair logic.
- `tests/html-contract.test.mjs`: contract tests for required DOM ids, function hooks, Worker scripts, and high-risk behavior guards.

## Main Layers

The generated single HTML file is organized into these conceptual layers:

1. **Markup and CSS**
   Top toolbar, table viewport, detail panel, popovers, context menu, modal viewer, and status bar.

2. **Shared Pure Helpers**
   Filtering, issue detection, and CSV helpers (including the streaming-compatible complex-field parser and export escaping) are inlined before the scripts that use them.

3. **Worker Sources**
   Worker scripts are embedded as `text/plain` and turned into Blob Workers at runtime with `createInlineWorker(scriptId)`.

4. **DOM Reference Layer**
   `els` centralizes `document.getElementById(...)` lookups.

5. **State Layer**
   `state` is the main mutable model for dataset, view, caches, selection, editing, Worker lifecycle, and UI interaction state.

6. **Data and Query Layer**
   Import parsers produce a dataset shape consumed by `setDataset(result)`. Querying and sorting are routed through the query Worker when ready, with main-thread fallback.

7. **Rendering Layer**
   `renderGrid()`, `renderRowsOnly()`, `renderHeader()`, `renderRows()`, `renderDetail()`, and modal renderers update the DOM from `state`.

8. **Event Wiring**
   Event listeners near the bottom connect controls to state mutations and render/update functions.

## Dataset Lifecycle

Typical CSV/JSONL path:

```text
File selected or dropped
→ handleFiles(...)
→ parseCsvFile(...) or parseJsonlFile(...)
→ csv-worker-source parses text
→ worker returns { headers, rows, issues, file }
→ setDataset(result)
→ rows become chunked rows facade
→ query worker is seeded with row chunks
→ matching local edit-recovery draft is checked
→ recomputeView()
→ renderGrid()
```

Typical Excel path:

```text
File selected or dropped
→ parseExcelFile(...)
→ safety checks for file size and sharedStrings.xml
→ excel-worker-source preferred path
→ worker loads SheetJS and builds first sheet dataset
→ setDataset(result)
```

For CSV/TSV/TXT/JSONL files at or above 24 MiB, `parseLargeTextFile(...)` takes a separate path. JSON always uses this indexed path so formatted object arrays are never materialized as one large string:

```text
File.stream() → large-data Worker → byte offset index + bounded previews
                         │                         │
                         └─ File.slice(...) ──────┴─→ cell / row / query messages
                                                        ↓
                                           main-thread byte-bounded caches
```

The original browser `File` remains the canonical byte source for the page lifetime; the application does not duplicate it into OPFS. The Worker keeps only compact cell/line byte offsets in growable typed arrays — previews are decoded from the file on demand, because a resident preview string per cell made Worker memory scale with cell count (roughly 119 bytes per cell, which put the advertised 500 MiB cap out of reach for narrow, many-row files). Retained index memory is now about 18 bytes per cell. `state.rows` remains a length-compatible facade for UI compatibility, while `getDisplayRow(...)`, `requestLargeCell(...)`, and `requestLargeRows(...)` keep full text out of the main thread until an explicit operation needs it. CSV-family files are capped at 2 GiB and JSON/JSONL at 1 GiB, but the byte cap is not what bounds a CSV: its index scales with cell count, so a 2 GiB file with 12 short columns holds 213M cells and peaks near 4.2 GB, while the same 2 GiB across 4 long text columns holds 4M cells and peaks near 0.24 GB. `warnIfProjectedCellCountIsLarge` projects the total from the 512 KiB sample and, above `LARGE_INDEX_CELL_WARNING_THRESHOLD` (120M), posts an `index-warning` before the scan starts so the projection is on screen while the cancel button is still live. It warns rather than refuses: the projection comes from a 512 KiB head sample and can be wrong, and the shapes that actually fail are rare. Every cap must stay within 4 GiB because the offsets are Uint32-based. The supported target is current desktop Chrome/Edge. Refresh recovery is intentionally not provided because the original `File` reference is page-lifetime state.

The Excel Worker contains the verified SheetJS source before its own handler code. It never imports runtime code or falls back to the main thread. Oversized or unsafe XLSX failures may offer the XLSX-to-CSV conversion path.

## Dataset Shape

Parser and sheet loaders should ultimately produce:

```js
{
  headers: string[],
  rows: string[][],
  issues: {
    inconsistentRows: Issue[],
    sparseRows: Issue[],
    longFields: Issue[],
    duplicateColumns: Issue[],
  },
  cellMeta: Map<string, CellMeta>,        // main-thread path
  cellMetaEntries: [string, CellMeta][],  // worker-transfer path
  file: {
    name: string,
    size: number,
    encoding: string,
    delimiter: string,
    parseMs: number,
    kind: "CSV" | "JSONL" | "Excel" | "Clipboard",
    sheetCount?: number,
  },
}
```

`setDataset(result)` is the canonical entry point after data load. Avoid manually setting `state.headers`, `state.rows`, or file stats from import code unless there is a very specific reason.

## Row Storage

Rows are stored behind a chunked array facade:

- `state.rows` supports exactly what call sites use: `state.rows.length`, `state.rows[index]`, `for...of`, and `forEach`. It is not an `Array`; there is deliberately no `map`, `slice`, or way to materialize every row.
- Internally, rows are chunked in `state.rowChunks`.
- Query Worker seeding sends `state.rowChunks`, `rowCount`, and `ROW_CHUNK_SIZE`.

Maintenance rules:

- Use `state.rows[index]` for row lookup.
- Use `state.rows.forEach(...)` or `for...of state.rows` for iteration.
- After structural row or column changes, reseed dependent Worker state with `seedQueryWorker()`.
- After loading a dataset, call `setDataset(result)` rather than assigning row chunks directly.

## State Model

Important `state` groups:

| Area | Fields | Notes |
| --- | --- | --- |
| Dataset | `headers`, `originalHeaders`, `rows`, `rowChunks`, `issues`, `cellMeta`, `file` | Canonical table data and metadata. |
| Excel | `excelWorker`, `excelSheetNames`, `activeSheetName`, `xlsxConversion` | The Worker owns SheetJS and workbook state; the main thread never retains a SheetJS workbook. |
| View | `viewIndices`, `rowPositionMap`, `matchedRows`, `visibleColumns`, `columnOrder`, `columnWidths`, `hiddenRows`, `sort`, `rowWindow` | Defines which rows/columns are visible, ordered, excluded, and finally sliced. |
| Filtering | `columnFilters`, `duplicateFilters`, `columnValueCache`, `columnValuePending`, `columnValueTokens`, `columnValueTokenCounter`, `columnFilterMenu` | Column value lists may be computed asynchronously per column; duplicate filters are group-level conditions. |
| Editing | `selected`, `cellEdit`, `editedCells`, `manualHighlights`, `undoStack`, `redoStack` | Cell editing, highlight state, and undo/redo history. |
| Recovery | `datasetRecoveryKey`, `pendingRecoveryDraft`, `recoveryDraftSaveTimer`, `hasBeforeUnloadGuard` | Local edit draft, matching state, delayed persistence, and leave-page protection. |
| Selection | `selectionAnchor`, `selectionRange`, `selectionDrag` | Spreadsheet-style cell, row, column, and all-table selection. |
| Rendering | `renderQueued`, `headerDirty`, `cellVersions`, `cellRenderCache` | Render scheduling and visible cell node caching. |
| Workers | `worker`, `queryWorker`, `queryToken`, `queryRowsVersion`, `queryWorkerReadyVersion`, `queryWorkerDirty` | CSV/JSONL parse worker and query worker lifecycle. |
| Large text | `largeDataWorker`, `largeData` | Original-file byte offsets, byte-bounded preview/cell/row caches, remote reads, and edit overlays. |
| Modal/detail | `detailVisibleChars`, `detailVisibleStart`, `modalVisibleChars`, `modalVisibleStart`, `modalCell`, `modalSplitResize`, `modalResize` | Paged large-cell viewing and split/resize state. |

## Workers

### CSV/JSONL Worker

`csv-worker-source` owns:

- CSV delimiter detection. Candidate delimiters are scored on field-count consistency and on whether data records reproduce a plausible header's column count. The detector may skip up to three leading single-cell preamble records, but charges a penalty when another candidate could split a skipped record. Width and variance contributions are capped, and Markdown-style `| a | b |` decoration is penalized, so embedded tables or a few malformed records cannot overwhelm the dominant CSV structure. `.tsv` files bypass detection and use Tab; the import controls can override both delimiter and header row when automatic detection remains ambiguous.
- CSV state-machine parsing. Standard CSV quoting remains the primary rule; the parser also conservatively retains unquoted JSON object/array fields, backslash-escaped delimiters, and fenced Markdown blocks so their commas/newlines do not become table boundaries.

The tolerant extensions are guarded, because an unterminated one used to swallow the rest of the file:

- A `{` or `[` only opens a structured field when the next character actually looks like JSON. Inside a quoted field the parser looks one character further so a field's own closing quote (`"{"`) is not mistaken for the start of a JSON string.
- Structured fields and code fences run under `CSV_TOLERANCE_MAX_CHARS`. Exceeding it rolls the parser back to the start of the field and replays the buffered text with tolerance disabled.
- A code fence or structured-field candidate still open at EOF is rolled back the same way, while parser diagnostics retain the corresponding unclosed-field warning.
- Speculative JSON/array handling is checked against a strict CSV shadow state at each physical line. If the candidate would merge rows that independently reproduce the header width, it is rolled back and replayed as ordinary CSV. A bracketed value that is not valid JSON may be accepted for compatibility only when it closes on the same physical line inside an already quoted field; later rows cannot accidentally validate it with a closing bracket.
- Inside quotes, `\` carries no special meaning at all; `"C:\dir\",next` closes at its own quote. `\` + delimiter is only treated as an escape outside quotes, and only when the next character is not an opening quote.

Tolerance is strict-first: the parser reads the whole input as plain RFC 4180 and hands only the records whose column count disagrees with the header to the tolerant machinery, re-reading each from that record's own offset and accepting the result only when it yields exactly the header's column count. A well-formed CSV therefore contains no anomalous records and never reaches the tolerant path at all — correctness is by construction rather than by after-the-fact safety nets. Three details are load-bearing:

- The local re-read must be given the header's column count. Every tolerant safety net keys off it, and a parser started mid-file would otherwise have learned nothing.
- A record's start offset must account for CRLF. `\r` triggers the record boundary while its `\n` is still unconsumed, so an unadjusted offset points at the newline and the re-read immediately emits an empty record.
- The first record of a multi-line value usually has the *right* column count (`1,[1,` is three fields) and the anomaly only surfaces rows later, so the repair walks backwards from the anomaly and takes the first re-read that both matches the header and actually covers the anomalous record.

Column count alone does not prove a record is right: a value beginning with a quote can make the strict parser swallow to EOF and still land on the header width. Whenever the strict parse ends inside an open quote, the final record is treated as anomalous unconditionally.

`escapeCsv` mirrors these rules: any value containing a backslash or backtick, or starting with `{`/`[`, is quoted on export, so the app can always re-read what it wrote. `escapeSpreadsheetFormula` leaves plain numbers alone rather than turning `-5` into `'-5`.
- JSONL object expansion.
- Text decoding with UTF-8 and GB18030/GBK fallback.
- Parser issue detection during CSV/JSONL import, including unclosed quotes, structured fields, or Markdown fences.

Main-thread entry points:

- `parseCsvFile(file)`
- `parseJsonlFile(file)`
- `createCsvWorker()`

Testing:

- `tests/csv-worker-core.test.mjs` extracts the embedded source and validates core parser behavior.

### Query Worker

`query-worker-source` owns:

- Current dataset row chunks.
- Search, matched-row calculation, column filter application, duplicate-value filtering, hidden-row exclusion, sorting, and final row-window slicing.
- Asynchronous unique-value counting for large column filter menus.

Main-thread coordination:

- `seedQueryWorker()` sends chunks after dataset or structural changes.
- `runQueryInWorker(request)` sends query requests.
- `applyQueryResult(result)` applies returned `viewIndices` and `matchedRows`.
- `computeViewSync(request)` is the fallback when Worker state is not ready. It and the query Worker both call `runViewQuery(...)` in `src/shared/filters.js`, so the two paths cannot disagree; the large-data Worker streams rows and keeps its own loop, sharing only `rowMatchesSearch(...)`.
- `patchQueryWorkerCells(changes)` patches edited cells without reseeding the entire dataset.

Staleness guards:

- `queryToken` invalidates old query replies.
- `queryRowsVersion` matches replies to the current dataset.
- `queryWorkerDirty` forces reseeding when edits happen before Worker readiness.

### Large Data Worker

`large-data-worker-source` is selected for CSV/TSV/TXT/JSONL files of at least 24 MiB, and for every JSON file regardless of size. JSON is decoded as UTF-8 only: its record boundaries come from a byte-level structural scan, and a GB18030 trail byte can collide with ` [ {`, so the CSV scanner's lead-byte skip does not transfer. It scans `File.stream()` as `Uint8Array` chunks and records each CSV cell (or JSONL line) as byte offsets. ASCII delimiters can be recognized before decoding for UTF-8 and GB18030/GBK input. `createCsvByteRecordParser` is the byte-offset twin of the in-memory record parser and reproduces the same rules — quoted fields, doubled quotes, the backslash rules, unquoted JSON/arrays, Markdown fences, CRLF, the JSON lookahead gate, the tolerance budget, the rollback, and state split across stream chunks — while emitting descriptors instead of strings.

This path is strict-first in the same sense as the in-memory one, with one structural difference: repairing an anomalous record needs bytes read back with `File.slice()`, so repair is asynchronous. The scan therefore proceeds in batches — feed a stream chunk, then process the records it produced — and a repair that consumes bytes past the record it replaced is reconciled by *records* rather than by bytes: the strict scan simply keeps going and records ending before the repair's end are discarded. Only when the repair's end lands inside a record does that remainder get re-parsed from a fresh strict parser. Skipping records rather than bytes is what keeps the two paths resynchronizing at the same offsets, and it makes the result independent of how the stream happens to be chunked.

The header row is likewise chosen from a *strict* sample parse (`sampleCsvRecords(..., { strict: true })`). Choosing it from a tolerant sample while indexing strictly makes the two paths pick different header rows.

Repairs are bounded: a re-read window starts at 64 KiB and grows to `INDEX_TOLERANCE_MAX_BYTES` only if no record completes, lookback is capped at `INDEX_REPAIR_MAX_LOOKBACK`, and at most `INDEX_REPAIR_MAX_RECORDS` records are re-read per file. Past that limit the strict result stands and the rows are reported as `列数不一致`, which is the documented fallback for input whose structure is inconsistent throughout. Because rolling back a committed row would leave a stale width behind, `maxColumns` and the "any row still mismatched" flag are computed from the finished index rather than accumulated as rows are written.

Two encoding hazards are handled here specifically, because this path parses bytes rather than decoded text:

- The 512 KiB detection sample is trimmed back to a UTF-8 character boundary before the `fatal: true` probe. Without it, a sample that cut a multi-byte character mid-sequence pushed ordinary UTF-8 CJK files onto the GB18030 branch and garbled the whole table. `TextDecoder("gb18030")` never throws, so that branch is validated by checking for replacement characters instead of by exception.
- Under GB18030/GBK the second byte of a character falls in `0x40-0xFE` and overlaps ASCII `\ [ { |` and backtick. The scanner skips whole characters after a `0x81-0xFE` lead byte so a Chinese character cannot be read as an escape or a structure opener.

Cell edits in large-file mode are owned by `largeData.editedValues` on the main thread and `cellOverrides` in the Worker; cached rows and previews are display copies that may be absent, so writers must not assume a row is loaded. The Worker services separate `get-previews`, `get-cell`, and `get-rows` requests. Exact text is decoded from `File.slice(start, end)` only when needed; previews read whole rows in one slice when the row is small and fall back to per-cell bounded reads for very large rows. `get-previews` returns one character more than `PREVIEW_LIMIT` so the main thread's `summarize()` can tell a truncated cell from one that merely fills the limit. Edits and derived columns are overlays over the immutable source index. Search/filter/sort operations decode bounded row batches, publish progress, and use query tokens to discard stale work; queries, unique-value scans, and column-profile scans each track their own latest token, so a newer request cancels an older one of the same kind only. A cancelled scan never publishes or caches a partial result, and every column scan answers with `-complete`, `-cancelled`, or `-error` so the main thread can release that column's pending state (`applyColumnValueReply`, `applyColumnProfileReply`). Read requests bypass the serial operation queue, so a long full-table scan cannot freeze viewport scrolling. The main thread warns after 15 seconds without load progress and fails the load after 45 seconds so a silently terminated Worker does not leave the UI waiting forever.

The main thread limits preview, full-cell, and full-row caches by estimated bytes rather than entry count. Detail and modal views render one text page at a time so a very large cell is not appended to one ever-growing DOM node.

Large CSV export requests 10 rows at a time and writes them directly through the File System Access writable stream. Browsers without that API may use the Blob fallback only below the expensive-operation guard; larger exports fail explicitly instead of risking an out-of-memory tab. XLSX necessarily materializes the workbook and is therefore disabled for large sources above that guard.

### Excel Worker

`excel-worker-source` owns the Excel parse and XLSX export paths:

- Receives the SHA-256-verified SheetJS source at build time; it performs no `importScripts()` or network request at runtime.
- Reads workbook with guarded low-memory options.
- Converts the selected sheet to headers/rows/issues.
- Returns transferable `cellMetaEntries` instead of a `Map`.
- Builds XLSX export buffers from a matrix supplied by the main thread.

Main-thread coordination:

- `startExcelWorkerParse(file, loadToken, startedAt)` starts workbook parsing.
- `requestExcelWorkerSheet(sheetName, startedAt, loadToken)` switches sheets through the Worker.
- `applyExcelWorkerSheetResult(message, loadToken)` normalizes and applies Worker results.
- `exportXlsxInWorker(matrix)` delegates XLSX writing to a temporary Worker.

Staleness guard:

- Excel parsing uses `loadToken` so stale async results do not overwrite a newer load.

## Rendering Model

Table rendering is virtualized.

- `renderGrid()` marks `headerDirty = true` and schedules a full table render.
- `renderRowsOnly()` schedules only row rendering and is used for scroll events.
- `queueGridRender()` coalesces rendering with `requestAnimationFrame`.
- `renderHeader()` rebuilds the sticky header only when needed.
- `renderRows()` renders only visible virtual rows plus buffer rows.

Maintenance rules:

- Use `renderRowsOnly()` for scroll-like changes that do not affect headers.
- Use `renderGrid()` when visible columns, column widths, sort indicator, selected columns, or dataset shape may affect the header.
- Keep `renderRows()` free of full-table work.
- Avoid adding expensive parsing or analysis inside row rendering. Prefer cached helpers or Worker precomputation.

## Cache And Invalidation Rules

| Cache | Owner | Invalidated When |
| --- | --- | --- |
| `columnValueCache` | Main thread | Dataset load, column edits, custom column add/delete, filter value source changes. |
| `columnValuePending` | Main thread | Same as column value cache, or when async result/error arrives. |
| `columnValueTokens` | Main thread | Cleared with column value cache, or per column when its async result/error arrives. |
| `cellRenderCache` | Main thread | Dataset load, structural column changes, or naturally by `cellVersions` after edits. |
| `cellVersions` | Main thread | Incremented by `touchCellVersion(rowIndex, columnIndex)` on cell value mutation. Reset on dataset/structural changes. |
| `rowPositionMap` | Main thread | Rebuilt whenever `viewIndices` changes. |
| Query Worker chunks | Query Worker | Seeded on dataset load and structural changes; patched on cell edits. |
| `issues` | Main thread / Workers | Full scan on import and structural changes; incremental row refresh on cell edits. |

Common mutation recipes:

### Editing One Cell

```text
setCellValue(...)
→ touchCellVersion(...)
→ invalidateColumnValueCache(columnIndex)
→ refreshIssuesAfterCellEdits(...)
→ patchQueryWorkerCells(...)
→ recomputeView()
→ renderDetail()/renderModal()/syncEditSummary()
```

### Adding A Custom Column

```text
mutate headers/originalHeaders/rows
→ update visibleColumns/customColumns/columnOrder/columnWidths
→ invalidateColumnValueCache()
→ reset cellVersions and cellRenderCache
→ analyzeRows(...)
→ seedQueryWorker()
→ updateSearchColumns()
→ renderColumnPopover()/renderColumnOverview()
→ recomputeView()
```

### Deleting A Custom Column

```text
remove header/originalHeader/row cells
→ reindex columnOrder, filters, customColumns, cellMeta
→ reindex edit/highlight maps and history
→ invalidate caches
→ seedQueryWorker()
→ recomputeView()
```

## Feature Workflows

### File Import

Use `handleFiles(files, sourceFileHandle)` as the format router. New file types should either produce the standard dataset shape or explicitly document why they bypass `setDataset`.

### Clipboard Import

Clipboard import builds a normal dataset through `buildClipboardDataset(...)` and then calls `setDataset(dataset)`.

### Search And Filtering

`recomputeView()` is the canonical view recalculation entry point. It builds a serializable request with `getViewQueryRequest()`, tries the Worker path, then falls back to `computeViewSync(request)`.

Column filter value lists use `getColumnUniqueValues(columnIndex)`. Large datasets can return an empty list while Worker computation is pending; UI must handle `isColumnValuePending(columnIndex)`.

Duplicate-value filters use exact non-empty cell strings and count duplicates across the full dataset. `rowWindow` is applied after filtering, exclusions, and sorting, so `first` and `range` always refer to positions in the current result.

### Derived Columns

`addDerivedColumn(...)` supports:

- Empty column.
- Sequence column.
- Copy existing column.
- Constant user-configured content.

Any new derived mode should update only this function and the add-column UI unless it needs a new shared state model.

### Concatenated Columns

Concatenated columns are custom columns. They reuse the custom-column deletion path and must append to both `headers` and `originalHeaders`.

### Export

Export uses current `viewIndices` and visible columns. CSV export is chunked through Blob parts; do not reintroduce one giant joined string for large exports.

### Edit Recovery And Leave Protection

`v2.3.6` treats changed or currently edited cells as recoverable local changes. The app uses `overscroll-behavior-x: contain` on the page and horizontal table regions to reduce touchpad overscroll navigation. When an edit exists, a `beforeunload` listener is attached; it is removed again once no cell changes remain.

Recovery drafts contain only the changed cell coordinates and values, not the complete source file. They are written immediately to `sessionStorage` and best-effort to IndexedDB. The draft key combines file kind, name, size, modification time, and sheet/delimiter so a matching draft can be offered after the same file is loaded again. Do not broaden this into complete-file persistence without revisiting the local-data privacy statement and capacity limits.

恢复草稿与大文件批量粘贴共用 `readDataCellValues(...)` 预读全部目标的真实原值，读取成功后才同步应用整批修改。原值快照独立于可淘汰的单元格缓存，并同时用于编辑追踪和撤销历史；预读期间切换数据集、改变列结构或编辑目标单元格会取消该批操作。待恢复草稿在成功应用前保留在 `pendingRecoveryDraft`，自动保存和页面离开时的 flush 不得覆盖它；读取失败保留完整草稿与恢复弹窗，允许重试。

## Async And Stale Result Guards

Use these guards consistently:

- `loadToken`: invalidates stale file parsing and Excel sheet loading.
- `queryToken`: invalidates stale query Worker responses.
- `columnValueTokens`: invalidates stale async unique-value responses per column.
- `queryRowsVersion`: ties Worker query data to the current dataset.

Rule of thumb: any async operation that can finish after a newer file load or newer query state must carry a token/version.

## Testing Strategy

Current tests are lightweight and fast:

- Parser behavior tests for CSV/JSONL Worker core, including relaxed JSON/Markdown fields and escaped-quote chunk boundaries.
- Query Worker tests for shared filtering semantics.
- Shared-core tests for filter, issue-analysis, and CSV escaping helpers.
- HTML contract tests for DOM ids, major functions, important implementation constraints, and embedded Worker syntax.

When adding features:

1. Add or update contract tests for new DOM ids and function hooks.
2. Add parser/worker-core tests if pure data behavior changes.
3. If a feature introduces async behavior, add a contract for stale guard usage.
4. Prefer real browser tests for future high-risk UI flows such as file import, filtering, adding columns, editing, and exporting.

## Known Maintenance Risks

- `index.html` is generated and still large. Review source files under `src/`, then rebuild before testing or distribution.
- Many tests assert presence of hooks rather than full runtime behavior. They prevent accidental removal but do not replace browser interaction tests.
- Shared helpers are text-inlined by the build script. Keep them free of DOM APIs, module syntax, and side effects so they can run in both the main thread and Workers.
- Cache invalidation is now a significant part of correctness. New mutations should explicitly consider all caches listed above.
- SheetJS is a fixed local build input. Any upgrade must update its SHA-256, SBOM, third-party notice, and Worker runtime test together.

## Application Source Boundaries

Application source is split along stable ownership boundaries while preserving the single-page distribution:

```text
src/
├─ app/
│  ├─ state.js
│  ├─ row-store.js
│  ├─ large-data.js
│  ├─ file-io.js
│  ├─ xlsx-zip.js
│  ├─ dialogs.js
│  ├─ filtering.js
│  ├─ view-query.js
│  ├─ profile.js
│  ├─ table.js
│  ├─ resize.js
│  ├─ editing.js
│  ├─ recovery-draft.js
│  ├─ clipboard.js
│  ├─ content-preview.js
│  ├─ columns.js
│  ├─ import.js
│  ├─ export.js
│  └─ main.js
├─ workers/
│  ├─ csv-worker.js
│  ├─ query-worker.js
│  ├─ large-data-worker.js
│  └─ excel-worker.js
└─ shared/
   ├─ csv-utils.js
   ├─ column-profile.js
   ├─ filters.js
   ├─ issues.js
   ├─ excel-utils.js
   └─ export-split.js
```

These files are ordered build fragments, not browser ES modules. `scripts/build-single-html.mjs` loads them in the order shown and inlines them into one shared script scope in `index.html`. Every fragment between `state.js` and `main.js` holds only function declarations (plus a few constants), so their relative order carries no meaning; only `state.js` first and `main.js` last are load-bearing. Keep declarations in the owning fragment, avoid introducing top-level side effects before `main.js`, and update the build-order contract test whenever a fragment is added or moved.
