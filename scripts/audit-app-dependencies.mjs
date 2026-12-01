import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const [parserPath, mode] = process.argv.slice(2);
if (!parserPath || (mode && mode !== "--graph")) {
  throw new Error("Usage: node scripts/audit-app-dependencies.mjs <typescript.js> [--graph]");
}
const ts = createRequire(import.meta.url)(resolve(parserPath));
const directories = ["src/app", "src/shared"];
const belongsToApp = (file) => file.startsWith("src/app/");
const readDiskSources = () => new Map(directories.flatMap((directory) =>
  readdirSync(directory).filter((name) => name.endsWith(".js")).map((name) => {
    const file = `${directory}/${name}`;
    return [file, readFileSync(file, "utf8")];
  }),
));

function resolveDependencies(sources) {
  const options = { allowJs: true, noLib: true, noResolve: true, noEmit: true, moduleDetection: ts.ModuleDetectionKind.Legacy };
  const host = ts.createCompilerHost(options);
  const inScope = new Map([...sources.keys()].map((file) => [ts.normalizePath(resolve(file)), file]));
  host.getSourceFile = (path, target) => {
    const file = inScope.get(ts.normalizePath(path));
    return file && ts.createSourceFile(path, sources.get(file), target, true, ts.ScriptKind.JS);
  };
  const program = ts.createProgram([...inScope.keys()], options, host);
  const checker = program.getTypeChecker();
  const globalObject = checker.resolveName("globalThis", undefined, ts.SymbolFlags.Value, false);
  const graph = new Map([...sources.keys()].map((file) => [file, new Map()]));
  for (const source of program.getSourceFiles()) {
    const file = inScope.get(source.fileName);
    if (!file) continue;
    const globalObjectType = checker.getTypeOfSymbolAtLocation(globalObject, source);
    function resolveGlobalProperty(receiver, key) {
      if (!ts.isIdentifier(receiver)) return undefined;
      const symbol = checker.getSymbolAtLocation(receiver);
      // 此解析器不加载 DOM 声明。未被源码遮蔽的 window 和 self 指向经典脚本全局对象。
      if (symbol === globalObject || (!symbol && (receiver.text === "window" || receiver.text === "self"))) {
        return checker.getPropertyOfType(globalObjectType, key);
      }
    }

    function visit(node) {
      const parent = node.parent;
      let symbol;
      if (ts.isIdentifier(node)) {
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
          symbol = resolveGlobalProperty(parent.expression, node.text);
        } else if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
          symbol = checker.getShorthandAssignmentValueSymbol(parent);
        } else {
          symbol = checker.getSymbolAtLocation(node);
        }
      } else if (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(parent) && parent.argumentExpression === node) {
        symbol = resolveGlobalProperty(parent.expression, node.text);
      }
      const owner = symbol?.valueDeclaration && inScope.get(symbol.valueDeclaration.getSourceFile().fileName);
      if (owner && owner !== file) {
        const dependencies = graph.get(file);
        if (!dependencies.has(owner)) dependencies.set(owner, new Set());
        dependencies.get(owner).add(node.text);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return graph;
}

function reachableFrom(graph, file) {
  const visited = new Set();
  const waiting = [...graph.get(file).keys()];
  while (waiting.length) {
    const next = waiting.pop();
    if (visited.has(next)) continue;
    visited.add(next);
    waiting.push(...graph.get(next).keys());
  }
  return visited;
}

function analyze(sources) {
  const graph = resolveDependencies(sources);
  const reachable = new Map([...graph.keys()].map((file) => [file, reachableFrom(graph, file)]));
  const edges = [...graph].flatMap(([from, targets]) => [...targets].map(([to, symbols]) => ({
    from, to, symbols: [...symbols].sort(), cyclic: reachable.get(to).has(from),
  }))).sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
  return edges;
}

function edgeKey({ from, to }) {
  return `${from} -> ${to}`;
}

const edges = analyze(readDiskSources());
const upward = edges.filter(({ from, to }) => !belongsToApp(from) && belongsToApp(to));
const entryImports = edges.filter(({ to }) => to === "src/app/main.js");
const stateToApp = edges.filter(({ from, to }) => from === "src/app/state.js" && belongsToApp(to));
const rowStoreToWorkflow = edges.filter(({ from, to }) => (
  from === "src/app/row-store.js" && belongsToApp(to) && to !== "src/app/state.js"
));
const indexedTransportToWorkflow = edges.filter(({ from, to }) => (
  from === "src/app/large-data.js" && belongsToApp(to) && !["src/app/row-store.js", "src/app/state.js"].includes(to)
));
const cyclic = edges.filter((edge) => edge.cyclic);
if (mode === "--graph") {
  console.log(JSON.stringify({ edges, sharedToApp: upward, entryImports, stateToApp, rowStoreToWorkflow, indexedTransportToWorkflow, cyclicCount: cyclic.length }, null, 2));
} else {
  const baseline = JSON.parse(readFileSync(new URL("app-cycle-baseline.json", import.meta.url), "utf8"));
  const baselineCycles = new Set(Object.entries(baseline).flatMap(([from, targets]) => targets.map((to) => edgeKey({ from, to }))));
  const currentCycles = new Set(cyclic.map(edgeKey));
  const added = cyclic.filter((edge) => !baselineCycles.has(edgeKey(edge)));
  const resolved = [...baselineCycles].filter((edge) => !currentCycles.has(edge));
  console.log(JSON.stringify({
    edges: edges.length,
    cyclicEdges: cyclic.length,
    baselineCyclicEdges: baselineCycles.size,
    newCyclicEdges: added,
    resolvedCyclicEdges: resolved,
    sharedToApp: upward,
    entryImports,
    stateToApp,
    rowStoreToWorkflow,
    indexedTransportToWorkflow,
  }, null, 2));
  if (added.length || resolved.length) process.exitCode = 1;
}
if (upward.length || entryImports.length || stateToApp.length || rowStoreToWorkflow.length || indexedTransportToWorkflow.length) process.exitCode = 1;
