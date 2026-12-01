# Repository Guidelines

## 项目结构与模块组织

本仓库是一个本地表格文件查看器，源码会构建成单个可部署的 `index.html`。
项目沟通和新增说明默认使用中文，提交信息沿用现有风格。

- `index.template.html`：HTML 外壳，包含构建占位符。
- `src/styles.css`：应用样式。
- `src/app/*.js`：主线程应用逻辑、状态管理与界面交互，按职责分文件（见 `docs/architecture.md`）。
- `src/shared/*.js`：构建时按需内联到主线程和各 Worker 的纯逻辑。
- `src/workers/*.js`：CSV/JSONL、查询、Excel 等 Worker 逻辑。
- `index.html`：构建产物。修改源码或模板后重新生成。
- `scripts/build-single-html.mjs`：将样式、主逻辑和 Worker 内联到 `index.html`。
- `scripts/serve.mjs`：本地静态服务器。
- `tests/*.test.mjs`：Node 测试，覆盖解析行为和 HTML 契约。
- `docs/`：架构说明和历史功能设计文档。

## 构建、测试与本地开发

- `npm run build`：从拆分源码重新生成 `index.html`。
- `npm run dev`：先构建，再在 `http://127.0.0.1:4173` 启动本地服务。
- `npm test`：先构建，再运行全部 `node --test` 测试。
- `npm run package`：先构建，再在 `dist/` 生成发布 ZIP 和 SHA-256 校验文件。
- `node scripts/serve.mjs`：不重新构建，直接服务当前文件。

项目无需安装 npm 依赖。如果 PowerShell 拦截 `npm.ps1`，用 `npm.cmd` 执行相同命令。

修改源码后先运行 `npm run build`，再用 `node --test tests/csv-worker-core.test.mjs` 等命令运行单个测试文件。按测试名筛选时可用 `node --test --test-name-pattern "build script composes" tests/html-contract.test.mjs`。

## 构建与运行时约束

- 修改源码或模板后，将重新生成的 `index.html` 与源文件一并纳入提交。CI 在构建和测试后执行 `git diff --exit-code -- index.html`。
- `scripts/build-single-html.mjs` 的 `scriptSources` 声明各运行目标的源码与顺序。`src/app/`、`src/shared/` 和 `src/workers/` 中的脚本片段禁止使用 `import` 或 `export`。新增片段时更新对应运行目标与相关行为测试。
- 主线程的 `src/app/` 片段保持 `state.js` 最先、`main.js` 最后。事件绑定与启动逻辑放在 `main.js`。共享逻辑保持无副作用，避免依赖 DOM。
- 其他片段不得引用 `main.js`。共享层不得引用主线程应用层。解除文件依赖循环时同步缩减架构基线。 [依赖审计](docs/single-html-build.md)
- `state.js` 提供基础状态、DOM 引用和 Worker 构造，不调入应用工作流。加载世代的启动和旧资源关闭由 `dataset.js` 协调。
- 列筛选菜单的活动列和搜索草稿由 `columnFilterMenu` 私有管理。外部调用方经其公开接口读取或操作菜单；筛选条件与缓存仍由应用状态管理。
- 查询协调层统一发布结果给 `visibleRows`。渲染、选择、剪贴板和导出通过其只读接口获取可见顺序与行位置。
- 数据导入统一通过 `setDataset(result)` 写入状态，视图重算统一走 `recomputeView()`。修改数据、渲染或异步查询时，按架构文档核对缓存失效和过期响应保护。 [架构说明](docs/architecture.md)

## 代码风格与命名约定

使用现代 JavaScript 和浏览器原生 API。JavaScript 使用两个空格缩进并保留分号，默认使用 `const`，需要重新赋值时使用 `let`。变量和函数使用 camelCase，常量使用 UPPER_SNAKE_CASE。DOM 引用集中放在 `els`，可变应用状态集中放在 `state`。一次性逻辑优先写成直接的小函数，不为 speculative features 增加抽象。

CSS 使用 `:root` 自定义属性、类选择器和紧凑的组件规则。新增样式前优先复用现有颜色、间距和控件模式。

## 测试规范

测试使用 Node 内置 test runner 和 `assert/strict`。测试文件命名为 `*.test.mjs`，放在 `tests/`。修复解析器或 UI 契约回归时，尽量先添加能复现问题的聚焦测试。提交前运行 `npm test`。

修改必需的 DOM ID、函数钩子或构建顺序时，同步更新 `tests/html-contract.test.mjs` 中的对应断言。

为 Worker 核心新增测试时，沿用现有测试通过 `vm.runInContext()` 加载脚本和读取测试导出的方式。 [CSV Worker 测试](tests/csv-worker-core.test.mjs)

## 提交与 Pull Request 规范

近期提交使用简短祈使句，例如 `Fix spreadsheet selection copy`、`Add table keyboard and range selection`。保持一次提交只解决一个明确问题，并描述用户可感知的行为变化。

PR 应包含简洁说明、已执行的测试、相关 issue 链接；涉及 UI 时附截图或录屏。若改动影响文件解析、导出行为、浏览器兼容性或本地数据隐私，应在 PR 中明确说明。

发布时同步核对 `package.json`、`sbom.cdx.json` 的 `metadata.component.version`、HTML 契约测试和发布文档中的版本。发布标签 `v<版本号>` 必须与 `package.json` 一致。

## 安全与配置提示

应用在浏览器本地处理用户文件。构建生成脚本哈希和 CSP，运行时由 `connect-src 'none'` 禁止外连。未经明确讨论，不要新增上传、远程处理或运行时外连。恢复草稿仅保存改动单元格的坐标、值及匹配所需的文件元数据。 [部署安全说明](docs/deployment-security.md)

SheetJS 从 `vendor/xlsx.full.min.js` 读取，构建按 SBOM 中的 SHA-256 校验原始字节后内联到 Excel Worker。升级时按部署安全文档同步更新依赖文件、SBOM 中的哈希、第三方声明、变更日志和测试。任何依赖或隐私影响变化都需要记录清楚。 [SheetJS 升级要求](docs/deployment-security.md)
