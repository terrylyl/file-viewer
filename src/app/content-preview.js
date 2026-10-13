function getLineCount(text) {
  if (!text) return 0;
  return String(text).split(/\r\n|\r|\n/).length;
}

function countOccurrences(text, query, caseSensitive) {
  if (!query) return 0;
  const haystack = normalizeForSearch(text, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  let found = haystack.indexOf(needle, offset);
  while (found >= 0) {
    count += 1;
    offset = found + needle.length;
    found = haystack.indexOf(needle, offset);
    if (count > 100000) break;
  }
  return count;
}

function renderTextContent(container, value, query, limit, meta = null, start = 0) {
  const text = value == null ? "" : String(value);
  const shown = text.slice(start, start + limit);
  renderCellDisplayContent(container, shown, query, meta, {
    allowHtml: Boolean(meta?.html) && shown.length === text.length,
  });
  if (start > 0 || start + shown.length < text.length) {
    const tail = document.createElement("div");
    tail.style.marginTop = "12px";
    tail.style.color = "var(--muted)";
    tail.textContent = `已显示 ${(start + 1).toLocaleString()}～${(start + shown.length).toLocaleString()} / ${text.length.toLocaleString()} 字符`;
    container.appendChild(tail);
  }
}

function looksLikeJson(text) {
  const value = String(text || "").trim();
  if (!/^[\[{]/.test(value)) return false;
  try {
    JSON.parse(value);
    return true;
  } catch (error) {
    return false;
  }
}

function looksLikeHtml(text) {
  const value = String(text || "").trim();
  return /<\/?[a-z][\s\S]*>/i.test(value) && /<[a-z][^>]*>/i.test(value);
}

function looksLikeMarkdown(text) {
  const value = String(text || "");
  return /(^|\n)#{1,6}\s+\S/.test(value) ||
    /(^|\n)```/.test(value) ||
    /(^|\n)\s*[-*+]\s+\S/.test(value) ||
    /(^|\n)>\s+\S/.test(value) ||
    /(^|\n)\|.+\|/.test(value);
}

function looksLikeCode(text) {
  const value = String(text || "");
  const lines = value.split(/\r\n|\r|\n/);
  if (lines.length < 2) return false;
  return /\b(function|const|let|var|class|return|import|export|def|SELECT|FROM|WHERE)\b/.test(value) ||
    /[{};]\s*(\r\n|\r|\n)/.test(value) ||
    lines.filter((line) => /^\s{2,}\S/.test(line)).length >= 2;
}

function detectModalFormat(text, meta = null) {
  if (meta?.html) return "html";
  if (looksLikeJson(text)) return "json";
  if (looksLikeHtml(text)) return "html";
  if (looksLikeMarkdown(text)) return "markdown";
  if (looksLikeCode(text)) return "code";
  return "plain";
}

function resolveModalFormat(text, meta = null) {
  const selected = els.modalFormatSelect.value || "auto";
  return selected === "auto" ? detectModalFormat(text, meta) : selected;
}

function showModalParseError(message) {
  const box = document.createElement("div");
  box.className = "modal-parse-error";
  box.textContent = message;
  els.modalParsedContent.appendChild(box);
}

function appendCodeBlock(parent, text, className = "modal-code-block") {
  const pre = document.createElement("pre");
  pre.className = className;
  const code = document.createElement("code");
  code.textContent = String(text || "");
  pre.appendChild(code);
  parent.appendChild(pre);
}

function appendJsonPrimitive(parent, value) {
  const span = document.createElement("span");
  if (typeof value === "string") {
    span.className = "json-string";
    span.textContent = JSON.stringify(value);
  } else if (typeof value === "number") {
    span.className = "json-number";
    span.textContent = String(value);
  } else if (typeof value === "boolean") {
    span.className = "json-boolean";
    span.textContent = String(value);
  } else {
    span.className = "json-null";
    span.textContent = "null";
  }
  parent.appendChild(span);
  if (typeof value === "string" && looksLikeMarkdown(value)) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "json-markdown-toggle";
    toggle.textContent = "解析 Markdown";
    toggle.setAttribute("aria-expanded", "false");
    const preview = document.createElement("div");
    preview.className = "json-markdown-preview";
    preview.hidden = true;
    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const expanded = toggle.getAttribute("aria-expanded") === "true";
      if (expanded) {
        preview.hidden = true;
        toggle.textContent = "解析 Markdown";
        toggle.setAttribute("aria-expanded", "false");
        return;
      }
      if (!preview.dataset.rendered) {
        renderMarkdownPreview(value, preview);
        preview.dataset.rendered = "true";
      }
      preview.hidden = false;
      toggle.textContent = "收起 Markdown";
      toggle.setAttribute("aria-expanded", "true");
    });
    parent.appendChild(toggle);
    parent.appendChild(preview);
  }
}

function appendJsonKey(parent, key) {
  if (key === "") return;
  const keySpan = document.createElement("span");
  keySpan.className = "json-key";
  keySpan.textContent = `${JSON.stringify(key)}: `;
  parent.appendChild(keySpan);
}

function appendJsonValue(parent, key, value, budget) {
  if (budget.count >= budget.limit) {
    if (!budget.truncated) {
      const note = document.createElement("div");
      note.className = "muted";
      note.textContent = `JSON 节点超过 ${budget.limit.toLocaleString()} 个，右侧已截断显示`;
      parent.appendChild(note);
      budget.truncated = true;
    }
    return;
  }
  budget.count += 1;

  if (value && typeof value === "object") {
    const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item]) : Object.entries(value);
    const details = document.createElement("details");
    details.open = budget.count < 80;
    const summary = document.createElement("summary");
    appendJsonKey(summary, key);
    summary.appendChild(document.createTextNode(Array.isArray(value) ? `Array(${entries.length})` : `Object(${entries.length})`));
    details.appendChild(summary);
    for (const [childKey, childValue] of entries) {
      appendJsonValue(details, childKey, childValue, budget);
    }
    parent.appendChild(details);
    return;
  }

  const row = document.createElement("div");
  appendJsonKey(row, key);
  appendJsonPrimitive(row, value);
  parent.appendChild(row);
}

function renderJsonPreview(text) {
  try {
    const parsed = JSON.parse(String(text || ""));
    const root = document.createElement("div");
    root.className = "json-viewer-root";
    appendJsonValue(root, "", parsed, { count: 0, limit: 2000, truncated: false });
    els.modalParsedContent.appendChild(root);
  } catch (error) {
    showModalParseError(`JSON 解析失败：${error.message}`);
    appendCodeBlock(els.modalParsedContent, text);
  }
}

function renderMarkdownInlineHtml(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function appendMarkdownInline(parent, text) {
  const span = document.createElement("span");
  span.innerHTML = renderMarkdownInlineHtml(text);
  parent.appendChild(span);
}

function renderMarkdownPreview(text, target = els.modalParsedContent) {
  const root = document.createElement("div");
  root.className = "markdown-preview";
  const lines = String(text || "").split(/\r\n|\r|\n/);
  let list = null;
  let listType = "";
  let codeFence = "";
  let codeLines = [];

  const closeList = () => {
    list = null;
    listType = "";
  };

  const ensureList = (type) => {
    if (!list || listType !== type) {
      closeList();
      list = document.createElement(type);
      listType = type;
      root.appendChild(list);
    }
    return list;
  };

  const flushCode = () => {
    appendCodeBlock(root, codeLines.join("\n"));
    codeLines = [];
    codeFence = "";
  };

  for (const line of lines) {
    const fence = line.match(/^```\s*(.*)$/);
    if (fence) {
      closeList();
      if (codeFence) flushCode();
      else codeFence = fence[1] || "code";
      continue;
    }
    if (codeFence) {
      codeLines.push(line);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = Math.min(3, heading[1].length);
      const title = document.createElement(`h${level}`);
      appendMarkdownInline(title, heading[2]);
      root.appendChild(title);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeList();
      const blockquote = document.createElement("blockquote");
      appendMarkdownInline(blockquote, quote[1]);
      root.appendChild(blockquote);
      continue;
    }

    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    const ordered = line.match(/^\s*\d+\.\s+(.+)$/);
    if (unordered || ordered) {
      const target = ensureList(unordered ? "ul" : "ol");
      const item = document.createElement("li");
      appendMarkdownInline(item, unordered ? unordered[1] : ordered[1]);
      target.appendChild(item);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    closeList();
    const paragraph = document.createElement("p");
    appendMarkdownInline(paragraph, line);
    root.appendChild(paragraph);
  }

  if (codeFence) flushCode();
  target.appendChild(root);
}

function sanitizeHtmlDocumentForPreview(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(html || ""), "text/html");
  doc.querySelectorAll("script, style, iframe, object, embed, link, meta, base").forEach((node) => node.remove());
  for (const element of doc.body.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value || "";
      if (name.startsWith("on")) {
        element.removeAttribute(attribute.name);
      } else if (["src", "srcset", "poster", "action"].includes(name)) {
        element.removeAttribute(attribute.name);
      } else if (["href", "xlink:href"].includes(name) && !value.trim().startsWith("#")) {
        element.removeAttribute(attribute.name);
      } else if (name === "style") {
        const style = sanitizeStyleAttribute(value);
        if (style) element.setAttribute("style", style);
        else element.removeAttribute(attribute.name);
      }
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:12px;font:14px/1.55 system-ui,sans-serif;color:#111827;}*{box-sizing:border-box;max-width:100%;}</style></head><body>${doc.body.innerHTML}</body></html>`;
}

function renderHtmlPreview(text) {
  const frame = document.createElement("iframe");
  frame.className = "html-preview-frame";
  frame.setAttribute("sandbox", "");
  frame.srcdoc = sanitizeHtmlDocumentForPreview(text);
  els.modalParsedContent.appendChild(frame);
}

function renderModalParsedContent(text, format, meta = null) {
  els.modalParsedContent.className = "modal-content modal-parsed-content";
  els.modalParsedContent.innerHTML = "";
  applyCellMetaStyle(els.modalParsedContent, null);
  if (format === "json") {
    renderJsonPreview(text);
  } else if (format === "markdown") {
    renderMarkdownPreview(text);
  } else if (format === "html") {
    renderHtmlPreview(meta?.html || text);
  } else if (format === "code") {
    appendCodeBlock(els.modalParsedContent, text);
  } else {
    appendLinkedText(els.modalParsedContent, text, "");
  }
}
