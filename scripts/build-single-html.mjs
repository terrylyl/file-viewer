import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Script } from "node:vm";

const templatePath = "index.template.html";
const outputPath = "index.html";
const sheetJsPath = "vendor/xlsx.full.min.js";

const scriptSources = {
  CSV_WORKER: [
    "src/shared/issues.js",
    "src/shared/csv-utils.js",
    "src/shared/csv-formula-repair.js",
    "src/workers/csv-worker.js",
  ],
  QUERY_WORKER: ["src/shared/column-profile.js", "src/shared/filters.js", "src/workers/query-worker.js"],
  LARGE_DATA_WORKER: [
    "src/shared/column-profile.js",
    "src/shared/filters.js",
    "src/shared/issues.js",
    "src/shared/csv-utils.js",
    "src/shared/csv-formula-repair.js",
    "src/shared/custom-columns.js",
    "src/shared/cell-preview.js",
    "src/workers/large-data-worker.js",
  ],
  EXCEL_WORKER: [sheetJsPath, "src/shared/issues.js", "src/shared/excel-utils.js", "src/workers/excel-worker.js"],
  APP_JS: [
    "src/shared/column-profile.js",
    "src/shared/filters.js",
    "src/shared/issues.js",
    "src/shared/csv-utils.js",
    "src/shared/excel-utils.js",
    "src/shared/export-split.js",
    "src/shared/custom-columns.js",
    "src/shared/cell-preview.js",
    "src/app/state.js",
    "src/app/row-store.js",
    "src/app/large-data.js",
    "src/app/file-io.js",
    "src/app/xlsx-zip.js",
    "src/app/dialogs.js",
    "src/app/filtering.js",
    "src/app/visible-rows.js",
    "src/app/view-query.js",
    "src/app/profile.js",
    "src/app/table.js",
    "src/app/resize.js",
    "src/app/editing.js",
    "src/app/recovery-draft.js",
    "src/app/clipboard.js",
    "src/app/content-preview.js",
    "src/app/column-filter-menu.js",
    "src/app/columns.js",
    "src/app/dataset.js",
    "src/app/dataset-summary.js",
    "src/app/import.js",
    "src/app/export.js",
    "src/app/main.js",
  ],
};

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n$/, "");
}

function indentBlock(text) {
  return text.split("\n").map((line) => (line ? `      ${line}` : "")).join("\n");
}

async function readSheetJs(path) {
  const [bytes, sbomSource] = await Promise.all([readFile(path), readFile("sbom.cdx.json", "utf8")]);
  const component = JSON.parse(sbomSource).components.find(({ purl }) => purl?.startsWith("pkg:npm/xlsx@"));
  const expectedHash = component?.properties?.find(({ name }) => name === "file-viewer:sha256")?.value;
  if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error("Missing or invalid SheetJS SHA-256 in sbom.cdx.json.");
  }
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== expectedHash) {
    throw new Error(`SheetJS integrity check failed: expected ${expectedHash}, received ${actualHash}.`);
  }
  return bytes.toString("utf8");
}

async function readSource(path) {
  return path === sheetJsPath ? readSheetJs(path) : normalizeNewlines(await readFile(path, "utf8"));
}

function fillTemplate(template, blocks) {
  const remaining = new Set(Object.keys(blocks));
  const html = template.replace(/\/\*__(\w+)__\*\//g, (placeholder, key) => {
    if (!Object.hasOwn(blocks, key)) throw new Error(`Unknown template placeholder: ${placeholder}`);
    if (!remaining.delete(key)) throw new Error(`Duplicate template placeholder: ${placeholder}`);
    return blocks[key];
  });
  if (remaining.size) throw new Error(`Missing template placeholder: ${[...remaining].join(", ")}`);
  return html;
}

const paths = new Set(Object.values(scriptSources).flat());
const [template, cssTemplate, layoutConfig, sourceEntries] = await Promise.all([
  readFile(templatePath, "utf8"),
  readSource("src/styles.css"),
  readSource("src/layout-breakpoints.json"),
  Promise.all([...paths].map(async (path) => [path, await readSource(path)])),
]);
const { narrowMaxWidth, compactMaxWidth } = JSON.parse(layoutConfig);
if (!Number.isSafeInteger(narrowMaxWidth) || !Number.isSafeInteger(compactMaxWidth)
  || compactMaxWidth <= 0 || narrowMaxWidth <= compactMaxWidth) {
  throw new Error("Invalid layout breakpoint widths in src/layout-breakpoints.json.");
}
const layoutQueries = {
  desktop: `(min-width: ${narrowMaxWidth + 1}px)`,
  narrow: `(max-width: ${narrowMaxWidth}px)`,
  compact: `(max-width: ${compactMaxWidth}px)`,
  aboveCompact: `(min-width: ${compactMaxWidth + 1}px)`,
};
const css = cssTemplate.replace(/\/\*__LAYOUT_(\w+)__\*\//g, (_placeholder, name) => {
  if (!Object.hasOwn(layoutQueries, name)) throw new Error(`Unknown layout query: ${name}`);
  return layoutQueries[name];
});
const appLayout = `const LAYOUT_QUERIES = Object.freeze(${JSON.stringify(layoutQueries)});\n`
  + `const NARROW_LAYOUT_MAX_WIDTH = ${narrowMaxWidth};\n\n`;
const sourceByPath = new Map(sourceEntries);
const scripts = Object.fromEntries(Object.entries(scriptSources).map(([key, inputs]) => {
  const prefix = key === "APP_JS" ? appLayout : "";
  const ownedSource = inputs.filter((path) => path !== sheetJsPath)
    .map((path) => sourceByPath.get(path)).join("\n\n");
  // 块级严格模式禁止同名函数声明，运行产物继续使用原有经典脚本作用域。
  new Script(`"use strict";\n{\n${prefix}${ownedSource}\n}`, { filename: key });
  return [key, prefix + inputs.map((path) => sourceByPath.get(path)).filter(Boolean).join("\n\n")];
}));
scripts.APP_JS = indentBlock(scripts.APP_JS);
const inlineAppHash = createHash("sha256").update(`\n${scripts.APP_JS}\n    `).digest("base64");
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'sha256-${inlineAppHash}'`,
  "style-src 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "worker-src blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const html = fillTemplate(template, { INLINE_CSS: indentBlock(css), ...scripts, CSP: contentSecurityPolicy });
await writeFile(outputPath, html.endsWith("\n") ? html : `${html}\n`);
console.log(`Built ${outputPath} from split sources.`);
