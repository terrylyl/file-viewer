# Single HTML Build

本项目现在支持“开发态多文件、交付态单文件”的轻拆分模式。

## What Changed

开发维护时可以编辑这些源码文件：

```text
src/styles.css
src/layout-breakpoints.json
src/shared/column-profile.js
src/shared/cell-preview.js
src/shared/custom-columns.js
src/shared/filters.js
src/shared/issues.js
src/shared/csv-utils.js
src/shared/csv-formula-repair.js
src/shared/excel-utils.js
src/shared/export-split.js
src/app/state.js
src/app/row-store.js
src/app/large-data.js
src/app/file-io.js
src/app/xlsx-zip.js
src/app/dialogs.js
src/app/filtering.js
src/app/visible-rows.js
src/app/view-query.js
src/app/profile.js
src/app/table.js
src/app/resize.js
src/app/editing.js
src/app/recovery-draft.js
src/app/clipboard.js
src/app/content-preview.js
src/app/column-filter-menu.js
src/app/columns.js
src/app/dataset.js
src/app/dataset-summary.js
src/app/import.js
src/app/export.js
src/app/main.js
src/workers/csv-worker.js
src/workers/query-worker.js
src/workers/large-data-worker.js
src/workers/excel-worker.js
```

`index.template.html` 是单页模板，包含内联占位符。

运行：

```bash
npm run build
```

会把 `src/` 中的源码重新内联生成最终的：

```text
index.html
```

其中 `src/shared/*.js` 会按需前置到主线程脚本和 Worker 脚本中；这些文件应保持为无 DOM、无模块语法、无副作用的纯函数集合。

响应式断点由 `src/layout-breakpoints.json` 定义。构建将样式中的 `LAYOUT` 标记和主线程的 `LAYOUT_QUERIES` 解析为同一组媒体查询。

最终分发仍然只需要发送构建后的 `index.html`。

## Development Flow

1. 修改 `src/...` 源文件。
2. 运行 `npm run build` 生成 `index.html`。
3. 运行 `npm test` 验证生成后的单页产物。
4. 运行 `npm run dev` 或直接分发 `index.html`。

## Rollback Plan

如果这个轻拆分模式不符合预期，可以回退到旧的“只维护 `index.html`”模式。

需要移除：

```text
index.template.html
src/
scripts/build-single-html.mjs
docs/single-html-build.md
```

并从 `package.json` 删除：

```json
"build": "node scripts/build-single-html.mjs"
```

保留当前已经生成好的 `index.html` 即可继续直接运行和分发。

如果使用 Git，推荐回退命令是按文件精确恢复，而不是全仓库 reset：

```bash
git restore index.template.html src scripts/build-single-html.mjs docs/single-html-build.md package.json
```

如果这些文件已经被提交，则用一次普通 revert commit 回退该提交即可。

## Important Notes

- `index.html` 是生成物，也是最终单文件分发物。
- `src/` 是维护源码，不需要发给最终使用者。
- 这个方案没有引入 bundler；构建脚本只是读取文件并做文本内联。
- `scriptSources` 声明每个脚本目标的输入片段。模板中的每个已声明占位符必须恰好出现一次，构建会拒绝未知占位符。
- 构建用严格块作用域检查每个自有脚本目标，阻止片段间的同名顶层声明被静默覆盖。浏览器仍执行原有的经典脚本，SheetJS 由锁定哈希及 Excel Worker 运行时测试验证。
- CI 的独立架构检查用固定版本 TypeScript Compiler API 解析主线程及共享片段的直接符号引用和可静态解析的全局属性。它禁止共享层和基础状态片段 `state.js` 依赖应用工作流、其他片段反向依赖入口 `main.js`，也禁止增加参与循环的文件边。解除循环后，在同一提交中从 `scripts/app-cycle-baseline.json` 删除对应边，避免已解除的循环日后恢复。
- 本地可运行 `node scripts/audit-app-dependencies.mjs <typescript.js>`。再传 `--graph` 可输出引用符号和完整边列表。解析器仅供架构检查使用，常规构建、测试和发布产物可以独立使用 Node.js。
- Git 固定单页模板和产物的 LF 换行，并按原始字节检出 SheetJS 和 CSV 测试夹具。CI 同时在 Linux 和启用 `core.autocrlf` 的 Windows 上验证构建。
- 修改 `index.html` 后再运行 `npm run build` 会被 `src/` 重新覆盖，所以后续维护应优先修改 `src/`。
