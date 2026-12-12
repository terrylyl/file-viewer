import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const main = readFileSync(new URL("../src/app/main.js", import.meta.url), "utf8");
const handlers = ["isEditableShortcutTarget", "handleCopyShortcut", "handlePasteIntoCustomColumns", "handleUndoShortcut"]
  .map((name) => {
    const match = main.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, "m"));
    assert.ok(match, `main.js should define ${name}`);
    return match[0];
  }).join("\n");

function workspace() {
  const actions = [];
  const state = { selected: {}, undoStack: [{}], redoStack: [{}] };
  const context = vm.createContext({
    Element: class {},
    state,
    copySelection: () => actions.push("copy"),
    undoLastAction: () => actions.push("undo"),
    redoLastAction: () => actions.push("redo"),
    pasteClipboardTextIntoSelection(text) { actions.push(text); return true; },
  });
  vm.runInContext(handlers, context);
  const event = {
    target: Object.assign(new context.Element(), { tagName: "DIV" }),
    clipboardData: { getData: (type) => type === "text/plain" ? "a\tb" : "" },
    preventDefault() { this.defaultPrevented = true; },
  };
  return { context, event, state, actions };
}

test("editable fields keep native copy, paste and undo shortcuts", () => {
  const { context, event, actions } = workspace();
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "DIV"]) {
    Object.assign(event.target, { tagName, isContentEditable: tagName === "DIV" });
    context.handleCopyShortcut(Object.assign(event, { key: "c", ctrlKey: true }));
    context.handlePasteIntoCustomColumns(event);
    context.handleUndoShortcut(Object.assign(event, { key: "z", ctrlKey: false, metaKey: true }));
    assert.ok(!event.defaultPrevented);
  }
  assert.deepEqual(actions, []);
});

test("workspace shortcuts consume only available selection and history actions", () => {
  const { context, event, state, actions } = workspace();
  const copy = { ...event, key: "C", metaKey: true };
  const undo = { ...event, key: "z", ctrlKey: true };
  function dispatch(expected) {
    for (const [handler, input] of [
      [context.handleCopyShortcut, copy],
      [context.handlePasteIntoCustomColumns, event],
      [context.handleUndoShortcut, undo],
      [context.handleUndoShortcut, { ...undo, shiftKey: true }],
    ]) {
      const request = { ...input, defaultPrevented: false };
      handler(request);
      assert.equal(request.defaultPrevented, expected, handler.name);
    }
  }
  dispatch(true);
  assert.deepEqual(actions, ["copy", "a\tb", "undo", "redo"]);

  actions.length = 0;
  state.selected = null;
  state.undoStack.length = state.redoStack.length = 0;
  context.pasteClipboardTextIntoSelection = () => false;
  dispatch(false);
  assert.deepEqual(actions, []);
});
