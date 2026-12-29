/* PaperReviewTool — Frontend Reading, Highlighting & Annotation Controller */
(() => {
  "use strict";

  const THEMES = ["paper", "light", "dark"];
  const DEFAULT_TAGS = ["润色", "逻辑", "核对引用", "术语", "补充", "删减", "其他"];

  const app = {
    state: null,
    currentFile: null,
    currentDoc: null,
    annotations: [],
    orphanedIds: new Set(),
    activeAnnoId: null,
    filterScope: "current", // current | all
    filterStatus: "open",   // open | all | resolved
    filterTag: "",
    exportStatus: "open",
    candidate: null, // Selection awaiting confirmation at the floating button
    pendingSelection: null, // New or explicitly replaced anchor, never a recovered legacy quote
    reselecting: false,
    editingAnnoId: null,
    selectedTag: "润色",
    prefs: {
      theme: "paper",
      font_size: 16,
      bilingual_view: "both",
      content_width: 100,
    },
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  /* ---------- Utilities ---------- */

  let toastTimer = null;
  function showToast(msg, duration = 2400) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), duration);
  }

  async function api(url, options = {}) {
    const opts = {
      headers: { "Content-Type": "application/json" },
      ...options,
    };
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------- Markdown + KaTeX Offline Rendering ---------- */

  function renderMarkdownWithMath(mdText) {
    if (!mdText) return "";
    const placeholders = [];
    const makeToken = (html) => {
      const idx = placeholders.length;
      placeholders.push(html);
      return `@@MATH_TOKEN_${idx}@@`;
    };

    // 1. Protect fenced code blocks so $ inside code isn't treated as math
    let work = mdText.replace(/```[\s\S]*?```/g, (m) => makeToken(marked.parse(m)));

    // 2. Protect inline code spans `...`
    work = work.replace(/`[^`\n]+`/g, (m) => makeToken(`<code>${escapeHtml(m.slice(1, -1))}</code>`));

    // 3. Protect escaped literal dollar \$
    work = work.replace(/\\\$/g, () => makeToken("$"));

    // 4. Display math $$ ... $$
    work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
      try {
        return makeToken(katex.renderToString(tex.trim(), { displayMode: true, throwOnError: false }));
      } catch {
        return makeToken(`<code>$$${escapeHtml(tex)}$$</code>`);
      }
    });

    // 5. Inline math $ ... $
    work = work.replace(/\$([^\n$]+?)\$/g, (_, tex) => {
      try {
        return makeToken(katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false }));
      } catch {
        return makeToken(`<code>$${escapeHtml(tex)}$</code>`);
      }
    });

    // 6. Parse Markdown
    let html = marked.parse(work, { gfm: true, breaks: false });

    // 7. Wrap tables for clean horizontal scrolling
    html = html.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");

    // 8. Restore placeholders
    html = html.replace(/@@MATH_TOKEN_(\d+)@@/g, (_, idx) => placeholders[Number(idx)] || "");
    return html;
  }

  /* ---------- Preferences ---------- */

  function initialWidthPercent(saved) {
    if (Number.isInteger(saved) && saved >= 1 && saved <= 100) return saved;
    // Before applying preferences the container fills the available reading area.
    const legacyMax = { narrow: 720, medium: 880, wide: 1120 }[saved];
    const available = $("#reader-container").clientWidth;
    if (!Number.isFinite(legacyMax) || !available) return 100;
    return Math.min(100, Math.max(1, Math.round(100 * legacyMax / available)));
  }

  function bindWidthControl() {
    const input = $("#reader-width");
    const button = $("#btn-width");
    const presets = [25, 50, 75, 100];
    let edited = false;
    // When jumping straight from typing to a preset, save only the final width.
    button.addEventListener("mousedown", (e) => {
      if (document.activeElement === input) e.preventDefault();
    });
    button.addEventListener("click", () => {
      const current = input.validity.valid ? input.valueAsNumber : app.prefs.content_width;
      const next = presets.find(width => width > current) ?? presets[0];
      edited = false;
      button.focus();
      savePreferences({ content_width: next });
    });
    input.addEventListener("focus", () => input.select());
    input.addEventListener("input", () => {
      edited = true;
      if (input.validity.valid) $("#reader-container").style.width = input.valueAsNumber + "%";
    });
    input.addEventListener("keydown", (e) => {
      if (e.isComposing || !["Enter", "Escape"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") edited = false;
      input.blur();
    });
    input.addEventListener("blur", () => {
      if (edited && input.validity.valid) {
        // Even re-entering the displayed value can replace an old pixel preset.
        savePreferences({ content_width: input.valueAsNumber });
      } else {
        if (edited) showToast("阅读宽度请输入 1 到 100 之间的整数");
        input.value = app.prefs.content_width;
        $("#reader-container").style.width = app.prefs.content_width + "%";
      }
      edited = false;
    });
  }

  function applyPreferences() {
    document.documentElement.setAttribute("data-theme", app.prefs.theme || "paper");
    document.documentElement.style.setProperty("--reader-font-size", `${app.prefs.font_size || 16}px`);
    $("#reader-width").value = app.prefs.content_width;
    $("#reader-container").style.width = app.prefs.content_width + "%";

    $$("#bilingual-controls button").forEach((btn) => {
      const active = btn.dataset.biview === app.prefs.bilingual_view;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  async function savePreferences(partial) {
    app.prefs = { ...app.prefs, ...partial };
    applyPreferences();
    try {
      await api("/api/preferences", {
        method: "POST",
        body: JSON.stringify(partial),
      });
    } catch (err) {
      showToast(`本次调整已生效，偏好保存失败：${err.message}`);
    }
  }

  function setCardView(card, view) {
    if (!card) return;
    const panes = card.querySelectorAll(":scope > .lang-pane");
    if (panes.length < 2) return;
    if (view !== "en" && view !== "zh") view = "both";
    panes.forEach(pane => pane.classList.toggle("hidden", view !== "both" && pane.dataset.lang !== view));
    card.querySelectorAll(".block-view button").forEach(btn => {
      const active = btn.dataset.blockView === view;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  function updateBilingualVisibility() {
    $$("#doc-article > .bilingual-card").forEach(card => setCardView(card, app.prefs.bilingual_view));
  }

  /* ---------- State & Workspace Loading ---------- */

  async function loadInitialState() {
    try {
      const state = await api("/api/state");
      app.state = state;
      if (state.preferences) {
        app.prefs = { ...app.prefs, ...state.preferences };
      }
      app.prefs.content_width = initialWidthPercent(app.prefs.content_width);
      applyPreferences();
      renderWorkspaceState();

      if (state.opened && state.files.length > 0) {
        await loadAllAnnotations();
        const first = pickInitialFile(state.files);
        await openDocument(first);
      } else {
        renderEmptyRecent(state.recent_projects || []);
      }
    } catch (err) {
      showToast(`加载状态失败：${err.message}`, 3500);
    }
  }

  function pickInitialFile(files) {
    if (app.currentFile && files.some((f) => f.file === app.currentFile)) {
      return app.currentFile;
    }
    const nonReadme = files.find((f) => f.name.toLowerCase() !== "readme.md");
    return (nonReadme || files[0]).file;
  }

  function renderWorkspaceState() {
    const st = app.state;
    if (!st) return;

    $("#project-name-label").textContent = st.opened ? st.project_name : "打开文档或文件夹…";
    $("#top-open-badge").textContent = st.summary ? st.summary.open : 0;
    $("#anno-storage-path").textContent = st.opened ? `批注目录：${st.annotation_dir}` : "未打开项目";
    $("#anno-storage-path").title = st.annotation_file || "";
    $("#btn-annotation-dir").disabled = !st.opened;
    $("#btn-annotation-dir").title = st.annotation_file || "请先打开文档或文件夹";
    $("#btn-export-save-disk").title = st.annotation_dir || "";

    renderFileList();
    renderRecentProjects("#modal-recent-list", st.recent_projects || []);
    renderEmptyRecent(st.recent_projects || []);

    $("#empty-state").classList.toggle("hidden", Boolean(st.opened));
    $("#doc-article").classList.toggle("hidden", !st.opened);
  }

  function renderFileList() {
    const container = $("#file-list");
    const files = app.state?.files || [];
    if (!files.length) {
      container.innerHTML = '<div class="anno-empty">暂无 Markdown 文件</div>';
      return;
    }
    container.innerHTML = files
      .map((f) => {
        const active = f.file === app.currentFile ? "active" : "";
        const modeLabel = f.mode === "bilingual" ? "双语" : "MD";
        const badge = f.open_count > 0 ? `<span class="file-badge" title="待处理批注">${f.open_count}</span>` : "";
        return `
          <div class="file-item ${active}" data-file="${escapeHtml(f.file)}">
            <div class="file-item-info">
              <div class="file-item-title">${escapeHtml(f.title)}</div>
              <div class="file-item-sub">
                <span class="mode-tag">${modeLabel}</span>
                <span>${escapeHtml(f.file)}</span>
              </div>
            </div>
            ${badge}
          </div>
        `;
      })
      .join("");

    $$("#file-list .file-item").forEach((el) => {
      el.addEventListener("click", () => openDocument(el.dataset.file));
    });
  }

  function renderOutline() {
    const container = $("#outline-list");
    const outline = app.currentDoc?.outline || [];
    if (!outline.length) {
      container.innerHTML = '<div class="anno-empty">本章暂无标题大纲</div>';
      return;
    }
    container.innerHTML = outline
      .map(
        (h) => `
        <div class="outline-item level-${Math.min(3, Math.max(1, h.level || 2))}" data-block-id="${escapeHtml(h.block_id)}">
          ${escapeHtml(h.title)}
        </div>
      `
      )
      .join("");

    $$("#outline-list .outline-item").forEach((el) => {
      el.addEventListener("click", () => scrollToBlock(el.dataset.blockId));
    });
  }

  function renderRecentProjects(selector, recents) {
    const el = $(selector);
    if (!el) return;
    if (!recents.length) {
      el.innerHTML = '<div class="anno-empty" style="padding:12px;">暂无历史记录</div>';
      return;
    }
    el.innerHTML = recents
      .map(
        (r) => `
        <div class="recent-item" data-path="${escapeHtml(r.path)}">
          <div>
            <div class="recent-name">${r.kind === "file" ? "📄" : "📁"} ${escapeHtml(r.name)}</div>
            <div class="recent-path">${escapeHtml(r.path)}</div>
          </div>
        </div>
      `
      )
      .join("");

    el.querySelectorAll(".recent-item").forEach((item) => {
      item.addEventListener("click", () => {
        closeModal("modal-open");
        openProjectPath(item.dataset.path);
      });
    });
  }

  function renderEmptyRecent(recents) {
    const el = $("#empty-recent-list");
    if (!el) return;
    if (!recents.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = '<div class="modal-section-label">最近打开的文档</div><div id="empty-recent-items"></div>';
    renderRecentProjects("#empty-recent-items", recents.slice(0, 5));
  }

  async function openProjectPath(pathStr) {
    if (!pathStr || !pathStr.trim()) return;
    try {
      const state = await api("/api/open", {
        method: "POST",
        body: JSON.stringify({ path: pathStr }),
      });
      app.state = state;
      app.currentFile = null;
      app.currentDoc = null;
      await loadAllAnnotations();
      renderWorkspaceState();
      if (state.files.length > 0) {
        await openDocument(pickInitialFile(state.files));
      }
      showToast(`已打开：${state.project_name}`);
    } catch (err) {
      showToast(`打开失败：${err.message}`, 3600);
    }
  }

  async function pickAndOpen(kind) {
    try {
      showToast(kind === "file" ? "请在弹出的系统窗口中选择 .md 文件…" : "请在弹出的系统窗口中选择文件夹…", 2000);
      const res = await api("/api/pick", {
        method: "POST",
        body: JSON.stringify({ kind }),
      });
      if (res.path) {
        closeModal("modal-open");
        await openProjectPath(res.path);
      }
    } catch (err) {
      showToast(`选择路径失败：${err.message}`, 3500);
    }
  }

  function bindStorageDialog() {
    const dialog = $("#storage-dialog");
    const input = $("#storage-input");
    const message = $("#storage-message");
    const apply = $("#storage-apply");
    let useExisting = false;
    let busy = false;

    function resetPrompt() {
      useExisting = false;
      message.textContent = "";
      apply.textContent = "保存位置";
    }
    function setBusy(value) {
      busy = value;
      dialog.querySelectorAll("button, input").forEach(el => el.disabled = value);
    }

    $("#btn-annotation-dir").addEventListener("click", () => {
      if (!app.state.default_annotation_dir) {
        showToast("请先重启 PaperReviewTool 服务，再刷新页面以使用保存位置功能。", 5000);
        return;
      }
      resetPrompt();
      $("#storage-current").textContent = app.state.annotation_file;
      input.value = app.state.annotation_dir;
      dialog.showModal();
      input.select();
    });
    dialog.addEventListener("cancel", e => { if (busy) e.preventDefault(); });
    $("#storage-close").onclick = $("#storage-cancel").onclick = () => dialog.close();
    input.addEventListener("input", resetPrompt);
    $("#storage-default").addEventListener("click", () => {
      resetPrompt();
      input.value = app.state.default_annotation_dir;
      input.focus();
    });
    $("#storage-browse").addEventListener("click", async () => {
      setBusy(true);
      try {
        const res = await api("/api/pick", {
          method: "POST", body: JSON.stringify({ kind: "annotation" }),
        });
        if (res.path) {
          resetPrompt();
          input.value = res.path;
        }
      } catch {
        resetPrompt();
        message.textContent = "无法打开系统文件夹选择器，请直接输入完整路径。";
      } finally {
        setBusy(false);
        input.focus();
      }
    });
    $("#storage-form").addEventListener("submit", async e => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        const res = await api("/api/annotation-dir", {
          method: "POST",
          body: JSON.stringify({
            source_path: app.state.source_path, path: input.value, use_existing: useExisting,
          }),
        });
        if (res.existing_count !== undefined) {
          useExisting = true;
          message.textContent = `该位置已有本项目的 ${res.existing_count} 条批注。切换后将读取这份记录，当前目录的批注仍会保留，两份记录不会合并。`;
          apply.textContent = "使用已有批注";
          return;
        }
        app.state = res.state;
        app.annotations = res.annotations;
        hideSelectionUI();
        app.activeAnnoId = null;
        renderWorkspaceState();
        applyAllHighlights();
        renderAnnotationList();
        dialog.close();
        showToast("已保存当前项目的批注位置");
      } catch (err) {
        resetPrompt();
        message.textContent = err.message;
      } finally {
        setBusy(false);
      }
    });
  }

  /* ---------- Document Rendering ---------- */

  async function openDocument(relFile, targetBlockId = null) {
    if (app.reselecting) {
      showToast("请先完成或取消重选");
      return;
    }
    try {
      hideSelectionUI();
      const doc = await api(`/api/document?file=${encodeURIComponent(relFile)}`);
      app.currentFile = relFile;
      app.currentDoc = doc;

      $("#bilingual-controls").classList.toggle("hidden", doc.mode !== "bilingual");
      renderFileList();
      renderOutline();
      renderDocumentContent(doc);
      applyAllHighlights();
      renderAnnotationList();

      if (targetBlockId) {
        setTimeout(() => scrollToBlock(targetBlockId), 60);
      } else {
        $("#reader-scroll").scrollTop = 0;
      }
    } catch (err) {
      showToast(`加载文档失败：${err.message}`, 3500);
    }
  }

  function renderDocumentContent(doc) {
    const article = $("#doc-article");
    const study = doc.mode === "generic" && doc.blocks.some(
      (block) => block.md?.split("\n").some((line) => line.trim() === "<!-- paper-review: study -->")
    );
    article.classList.toggle("study-sheet", study);
    const headerHtml = `
      <div class="doc-header">
        <h1>${escapeHtml(doc.title)}</h1>
        ${doc.subtitle ? `<div class="doc-subtitle">${escapeHtml(doc.subtitle)}</div>` : ""}
        ${doc.intro ? `<div class="doc-intro">${escapeHtml(doc.intro)}</div>` : ""}
      </div>
    `;

    let bodyHtml = "";
    if (doc.mode === "bilingual") {
      bodyHtml = doc.blocks
        .map((blk) => {
          const headingHtml =
            blk.heading && blk.index > 1
              ? `<h2 class="block-section-heading">${escapeHtml(blk.heading)}</h2>`
              : "";
          const viewControls = blk.en_md && blk.zh_md
            ? `<div class="segmented block-view" role="group" aria-label="第 ${blk.index} 节显示语言">
                 <button type="button" data-block-view="both" title="本节中英对照">对照</button>
                 <button type="button" data-block-view="en" title="本节仅显示英文">英文</button>
                 <button type="button" data-block-view="zh" title="本节仅显示中文">中文</button>
               </div>`
            : "";
          const panes = ["en", "zh"].map(lang => {
            const md = blk[lang + "_md"];
            if (!md) return "";
            const label = lang === "en" ? `English · ${String(blk.index).padStart(2, "0")}` : "中文";
            return `<div class="lang-pane" data-lang="${lang}">
                      <div class="lang-label">${label}</div>
                      <div class="annotatable-body" data-block-id="${escapeHtml(blk.block_id)}" data-lang="${lang}">${renderMarkdownWithMath(md)}</div>
                    </div>`;
          }).join("");
          const latexHtml = blk.raw_latex
            ? `<details class="latex-details">
                 <summary>查看原始 LaTeX</summary>
                 <pre>${escapeHtml(blk.raw_latex)}</pre>
               </details>`
            : "";

          return `
            ${headingHtml}
            <section class="bilingual-card" data-block-wrapper="${escapeHtml(blk.block_id)}">
              <div class="block-meta-bar">
                ${viewControls}
                <span class="block-id-chip">${escapeHtml(blk.block_id)}</span>
                <div class="block-actions">
                  <span class="block-anno-slot" data-anno-slot="${escapeHtml(blk.block_id)}"></span>
                  <button type="button" class="block-action-btn" data-block-annotate="${escapeHtml(blk.block_id)}" data-block-lang="both">
                    + 批注本段
                  </button>
                </div>
              </div>
              ${panes}
              ${latexHtml}
            </section>
          `;
        })
        .join("");
    } else {
      bodyHtml = doc.blocks
        .map((blk) => {
          const rendered = renderMarkdownWithMath(blk.md);
          return `
            <section class="generic-block" data-block-wrapper="${escapeHtml(blk.block_id)}">
              <div class="generic-hover-bar">
                <span class="block-anno-slot" data-anno-slot="${escapeHtml(blk.block_id)}"></span>
                <button type="button" class="block-action-btn" data-block-annotate="${escapeHtml(blk.block_id)}" data-block-lang="text">
                  + 批注
                </button>
              </div>
              <div class="annotatable-body" data-block-id="${escapeHtml(blk.block_id)}" data-lang="text">${rendered}</div>
            </section>
          `;
        })
        .join("");
    }

    // The Markdown H1 stays annotatable in study mode.
    article.innerHTML = (study && doc.blocks[0]?.heading_level === 1 ? "" : headerHtml) + bodyHtml;
    updateBilingualVisibility();

    if (study) {
      const anchors = new Map();
      for (const h of doc.outline) {
        const base = h.title.trim().toLowerCase().replace(/\s/g, " ")
          .replace(/[^\p{L}\p{N}_ -]/gu, "").replace(/ /g, "-");
        if (!base) continue;
        let slug = base, suffix = 0;
        while (anchors.has(slug)) slug = base + "-" + (++suffix);
        anchors.set(slug, h.block_id);
      }
      article.querySelectorAll('.annotatable-body a[href^="#"]').forEach((link) => {
        let slug;
        try { slug = decodeURIComponent(link.getAttribute("href").slice(1)); }
        catch { return; }
        if (!anchors.has(slug)) return;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          scrollToBlock(anchors.get(slug));
        });
      });
      article.querySelectorAll(".annotatable-body blockquote").forEach((quote) => {
        const label = quote.querySelector("p:first-child > strong:first-child")?.textContent;
        if (label === "原文定位") quote.classList.add("study-source");
        if (label === "提示" || label === "补充") quote.classList.add("study-note");
      });
    }

    // Wire internal markdown links between chapters
    article.querySelectorAll(".annotatable-body a").forEach((a) => {
      const href = a.getAttribute("href") || "";
      if (href.endsWith(".md") && !href.startsWith("http")) {
        a.addEventListener("click", (e) => {
          e.preventDefault();
          const target = app.state.files.find((f) => f.file === href || f.name === href);
          if (target) openDocument(target.file);
        });
      }
    });

    // Wire block-level annotate buttons
    article.querySelectorAll("[data-block-annotate]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const blockId = btn.dataset.blockAnnotate;
        const lang = btn.dataset.blockLang || "text";
        const rect = btn.getBoundingClientRect();
        chooseAnchor(
          {
            file: app.currentFile,
            block_id: blockId,
            lang,
            anchor_mode: "block",
            quote: "",
            prefix: "",
            suffix: "",
            start_offset: null,
            end_offset: null,
          },
          rect
        );
      });
    });
  }

  /* ---------- TextQuoteSelector Anchoring & Highlighting ---------- */

  // KaTeX contains both a visual tree and hidden MathML. Index the original
  // TeX once and treat the rendered expression as a single selectable unit.
  function indexContent(root) {
    const nodes = [];
    let fullText = "";
    function visit(node) {
      let text;
      const math = node.nodeType === Node.ELEMENT_NODE &&
        node.matches(".katex-display, .katex, .katex-error");
      if (math) {
        const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent
          ?? node.textContent;
        const delimiter = node.classList.contains("katex-display") ? "$$" : "$";
        text = delimiter + tex + delimiter;
      } else if (node.nodeType === Node.TEXT_NODE) {
        text = node.data;
      } else {
        node.childNodes.forEach(visit);
        return;
      }
      if (!text) return;
      const start = fullText.length;
      fullText += text;
      nodes.push({ node, start, end: fullText.length, text, math });
    }
    visit(root);
    return { nodes, fullText };
  }

  function quoteAnchor(fullText, start, end) {
    const raw = fullText.slice(start, end);
    const quote = raw.trim();
    if (!quote) return null;
    start += raw.length - raw.trimStart().length;
    end = start + quote.length;
    return {
      quote,
      prefix: fullText.slice(Math.max(0, start - 32), start),
      suffix: fullText.slice(end, end + 32),
      start_offset: start,
      end_offset: end,
    };
  }

  function selectionAnchor(root, range) {
    const { nodes, fullText } = indexContent(root);
    const selected = nodes.filter(item => range.intersectsNode(item.node));
    if (!selected.length) return null;
    const first = selected[0], last = selected[selected.length - 1];
    const start = first.node === range.startContainer && !first.math
      ? first.start + range.startOffset : first.start;
    const end = last.node === range.endContainer && !last.math
      ? last.start + range.endOffset : last.end;
    return quoteAnchor(fullText, start, end);
  }

  // Older versions omitted math from text offsets, or saved only the visible
  // glyphs with null offsets. Recover only when the original context agrees.
  function legacyMathAnchor({ nodes, fullText }, anno) {
    if (!nodes.some(n => n.math)) return null;
    const { start_offset: start, end_offset: end, quote } = anno;
    if (start == null && end == null) {
      const hits = nodes.filter(n => n.math &&
        (n.node.querySelector(".katex-html")?.textContent === quote ||
         n.node.querySelector('annotation[encoding="application/x-tex"]')?.textContent === quote));
      return hits.length === 1 ? quoteAnchor(fullText, hits[0].start, hits[0].end) : null;
    }
    if (!Number.isInteger(start) || end !== start + quote.length || fullText.includes(quote)) return null;
    const plain = nodes.filter(n => !n.math).map(n => n.text).join("");
    if (plain.slice(start, end) !== quote ||
        !plain.slice(0, start).endsWith(anno.prefix || "") ||
        !plain.slice(end).startsWith(anno.suffix || "")) return null;
    let skipped = 0, before = 0;
    for (const item of nodes) {
      if (!item.math) continue;
      const position = item.start - skipped;
      if (position >= end) break;
      skipped += item.text.length;
      if (position <= start) before = skipped;
    }
    return skipped > before ? quoteAnchor(fullText, start + before, end + skipped) : null;
  }

  function findQuoteOffset({ fullText, nodes }, anno) {
    const quote = anno.quote || "";
    if (!quote) return -1;
    const formulas = nodes.filter(n => n.math);
    const insideMath = pos => formulas.some(n => n.start < pos && pos < n.end);
    const pre = (anno.prefix || "").slice(-24);
    const suf = (anno.suffix || "").slice(0, 24);
    const saved = anno.start_offset ?? 0;
    let best = -1, score = -1;
    for (let pos = fullText.indexOf(quote); pos !== -1; pos = fullText.indexOf(quote, pos + 1)) {
      const end = pos + quote.length;
      // A word in the prose must not match a substring of a TeX command.
      if (insideMath(pos) || insideMath(end)) continue;
      const context = Number(fullText.endsWith(pre, pos)) + Number(fullText.startsWith(suf, end));
      if (context > score || (context === score && Math.abs(pos - saved) < Math.abs(best - saved))) {
        best = pos;
        score = context;
      }
    }
    return best;
  }

  function unwrapHighlights(container) {
    const marks = Array.from(container.querySelectorAll("mark.anno-mark"));
    marks.forEach((mark) => {
      const parent = mark.parentNode;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    });
    container.normalize();
  }

  function wrapRangeInContainer(container, startOffset, endOffset, anno) {
    const { nodes } = indexContent(container);
    const affected = nodes.filter((n) => n.end > startOffset && n.start < endOffset);
    // Wrap from last node to first so node offsets remain valid
    for (let i = affected.length - 1; i >= 0; i--) {
      const item = affected[i];
      let targetNode = item.node;
      if (!item.math) {
        const localStart = Math.max(0, startOffset - item.start);
        const localEnd = Math.min(item.text.length, endOffset - item.start);
        if (localEnd < item.text.length) targetNode.splitText(localEnd);
        if (localStart > 0) targetNode = targetNode.splitText(localStart);
      }

      const mark = document.createElement("mark");
      mark.className = `anno-mark${anno.status === "resolved" ? " resolved" : ""}${anno.id === app.activeAnnoId ? " active" : ""}`;
      if (item.math && targetNode.classList.contains("katex-display")) mark.classList.add("display-math");
      mark.dataset.annoId = anno.id;
      mark.title = `[${anno.tag}] ${anno.comment}`;
      targetNode.parentNode.insertBefore(mark, targetNode);
      mark.appendChild(targetNode);
    }
  }

  function applyAllHighlights() {
    app.orphanedIds.clear();
    if (!app.currentFile) return;

    // Clear existing marks and block counts
    $$(".annotatable-body").forEach((c) => unwrapHighlights(c));
    $$(".block-anno-slot").forEach((s) => (s.innerHTML = ""));
    $$(".generic-block").forEach((b) => b.classList.remove("has-annos"));

    const fileAnnos = app.annotations.filter((a) => a.file === app.currentFile);
    const countsByBlock = new Map();

    // Group selection annotations by container (block_id + lang)
    const byContainer = new Map();
    for (const anno of fileAnnos) {
      countsByBlock.set(anno.block_id, (countsByBlock.get(anno.block_id) || 0) + 1);
      if (anno.anchor_mode === "selection" && anno.quote) {
        const key = `${anno.block_id}__${anno.lang}`;
        if (!byContainer.has(key)) byContainer.set(key, []);
        byContainer.get(key).push(anno);
      }
    }

    // Apply highlights per container
    for (const [key, list] of byContainer.entries()) {
      const split = key.lastIndexOf("__");
      const blockId = key.slice(0, split), lang = key.slice(split + 2);
      const container = document.querySelector(
        `.annotatable-body[data-block-id="${CSS.escape(blockId)}"][data-lang="${CSS.escape(lang)}"]`
      );
      if (!container) {
        list.forEach((a) => app.orphanedIds.add(a.id));
        continue;
      }

      const content = indexContent(container);
      const matched = [];
      for (const anno of list) {
        const recovered = legacyMathAnchor(content, anno);
        anno.recoveredQuote = recovered?.quote ?? null;
        const start = recovered?.start_offset ?? findQuoteOffset(content, anno);
        if (start === -1) {
          app.orphanedIds.add(anno.id);
        } else {
          matched.push({ anno, start, end: recovered?.end_offset ?? start + anno.quote.length });
        }
      }

      // Keep both annotations when a sentence contains an annotated formula.
      // Wrap the shorter selection last so it remains clickable inside the longer one.
      matched.sort((a, b) => (b.end - b.start) - (a.end - a.start));
      for (const m of matched) {
        wrapRangeInContainer(container, m.start, m.end, m.anno);
      }
    }

    // Bind click on highlights
    $$("mark.anno-mark").forEach((mark) => {
      mark.addEventListener("click", (e) => {
        e.stopPropagation();
        if (app.reselecting || !window.getSelection()?.isCollapsed) return;
        focusAnnotation(mark.dataset.annoId, false);
      });
    });

    // Render per-block annotation pill badges
    for (const [blockId, count] of countsByBlock.entries()) {
      const slot = document.querySelector(`[data-anno-slot="${CSS.escape(blockId)}"]`);
      if (slot) {
        slot.innerHTML = `<span class="block-anno-pill" title="查看本段批注">💬 ${count}</span>`;
        slot.querySelector(".block-anno-pill").addEventListener("click", () => {
          const first = fileAnnos.find((a) => a.block_id === blockId);
          if (first) focusAnnotation(first.id, false);
        });
      }
      const wrapper = document.querySelector(`[data-block-wrapper="${CSS.escape(blockId)}"]`);
      if (wrapper && wrapper.classList.contains("generic-block")) {
        wrapper.classList.add("has-annos");
      }
    }
  }

  /* ---------- Selection Capture ---------- */

  function handleSelectionMouseUp(e) {
    // Ignore selections inside popover, modals, or sidebars
    if (
      !$("#composer-popover").classList.contains("hidden") ||
      e.target.closest("#composer-popover, #reselect-bar") ||
      e.target.closest("#selection-fab") ||
      e.target.closest(".modal-backdrop") ||
      e.target.closest(".sidebar")
    ) {
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      $("#selection-fab").classList.add("hidden");
      return;
    }

    const range = sel.getRangeAt(0);
    const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
    const endEl = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer;
    const startBody = startEl?.closest(".annotatable-body");
    const endBody = endEl?.closest(".annotatable-body");

    if (!startBody || startBody !== endBody) {
      $("#selection-fab").classList.add("hidden");
      return;
    }

    const anchor = selectionAnchor(startBody, range);
    if (!anchor) {
      $("#selection-fab").classList.add("hidden");
      return;
    }

    app.candidate = {
      file: app.currentFile,
      block_id: startBody.dataset.blockId,
      lang: startBody.dataset.lang || "text",
      anchor_mode: "selection",
      ...anchor,
    };

    const rect = range.getBoundingClientRect();
    const fab = $("#selection-fab");
    fab.textContent = app.reselecting ? "使用此选区" : "✎ 添加批注";
    fab.classList.remove("hidden");
    const fabW = fab.offsetWidth || 100;
    const left = Math.min(window.innerWidth - fabW - 12, Math.max(12, rect.left + rect.width / 2 - fabW / 2));
    const bottom = app.reselecting ? $("#reselect-bar").getBoundingClientRect().top : window.innerHeight;
    const top = Math.max(60, Math.min(rect.top - 40, bottom - fab.offsetHeight - 8));
    fab.style.left = `${left}px`;
    fab.style.top = `${top}px`;
  }

  function hideSelectionUI() {
    $("#selection-fab").classList.add("hidden");
    $("#composer-popover").classList.add("hidden");
    setReselecting(false);
    app.candidate = null;
    app.pendingSelection = null;
    app.editingAnnoId = null;
  }

  /* ---------- Composer Popover ---------- */

  function projectTags() {
    return new Set([...DEFAULT_TAGS, ...app.annotations.map(a => a.tag).filter(Boolean)]);
  }

  function updateTagButtons() {
    const tag = $("#custom-tag").value.trim() || app.selectedTag;
    $$("#composer-tags .tag-pill").forEach((p) => {
      const active = p.dataset.tag === tag;
      p.classList.toggle("active", active);
      p.setAttribute("aria-pressed", String(active));
    });
  }

  function renderComposerTags(tag) {
    $("#custom-tag").value = "";
    app.selectedTag = tag || DEFAULT_TAGS[0];
    const pills = $("#composer-tags");
    pills.replaceChildren();
    for (const name of projectTags()) {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "tag-pill";
      pill.dataset.tag = name;
      pill.textContent = name;
      pills.append(pill);
    }
    updateTagButtons();
  }

  function positionPopover(anchorRect) {
    const pop = $("#composer-popover");
    pop.classList.remove("hidden");
    const w = pop.offsetWidth || 370;
    const h = pop.offsetHeight || 280;
    let left = anchorRect ? anchorRect.left : window.innerWidth / 2 - w / 2;
    let top = anchorRect ? anchorRect.bottom + 10 : window.innerHeight / 2 - h / 2;
    if (left + w > window.innerWidth - 16) left = window.innerWidth - w - 16;
    if (left < 16) left = 16;
    if (top + h > window.innerHeight - 16) {
      top = anchorRect ? Math.max(60, anchorRect.top - h - 10) : Math.max(60, window.innerHeight - h - 16);
    }
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function showComposer(anchor, rect) {
    setReselecting(false);
    $("#selection-fab").classList.add("hidden");
    app.candidate = null;
    const block = anchor.anchor_mode === "block";
    $("#composer-title").textContent = app.editingAnnoId ? "编辑批注" : block ? "添加整段批注" : "添加划词批注";
    $("#composer-anchor-meta").textContent = `${anchor.block_id} · ${anchor.lang}`;
    $("#composer-quote").textContent = block ? "整段批注" : anchor.recoveredQuote || anchor.quote;
    $("#btn-reselect").disabled = anchor.file !== app.currentFile;
    positionPopover(rect);
    $("#composer-tags .active")?.scrollIntoView({ block: "nearest" });
    $("#composer-textarea").focus();
  }

  function chooseAnchor(anchor, rect) {
    if (!app.reselecting) {
      app.editingAnnoId = null;
      renderComposerTags(app.filterTag);
      $("#composer-textarea").value = "";
    }
    app.pendingSelection = anchor;
    showComposer(anchor, rect);
  }

  async function openComposerForEdit(anno, rect) {
    if (anno.file !== app.currentFile) {
      await openDocument(anno.file);
    }
    app.editingAnnoId = anno.id;
    app.pendingSelection = null;
    renderComposerTags(anno.tag);
    $("#composer-textarea").value = anno.comment || "";
    showComposer(anno, rect);
  }

  function setReselecting(active) {
    app.reselecting = active;
    $("#reselect-bar").classList.toggle("hidden", !active);
    // Keep the draft intact while the reader is being used to choose its target.
    $("#right-sidebar").inert = active;
    $("#btn-open-project").disabled = active;
  }

  function startReselection() {
    const anchor = app.pendingSelection || app.annotations.find(a => a.id === app.editingAnnoId);
    if (!anchor || anchor.file !== app.currentFile) return;
    setReselecting(true);
    window.getSelection()?.removeAllRanges();
    $("#composer-popover").classList.add("hidden");
    scrollToBlock(anchor.block_id);
  }

  function cancelReselection() {
    const anchor = app.pendingSelection || app.annotations.find(a => a.id === app.editingAnnoId);
    window.getSelection()?.removeAllRanges();
    if (anchor) showComposer(anchor);
    else hideSelectionUI();
  }

  async function saveComposer() {
    const comment = $("#composer-textarea").value.trim();
    const tag = $("#custom-tag").value.trim() || app.selectedTag;
    if (!comment) {
      showToast("请输入批注内容");
      $("#composer-textarea").focus();
      return;
    }

    try {
      if (app.editingAnnoId) {
        const res = await api(`/api/annotations/${encodeURIComponent(app.editingAnnoId)}`, {
          method: "PUT",
          body: JSON.stringify({ ...app.pendingSelection, comment, tag }),
        });
        const idx = app.annotations.findIndex((a) => a.id === app.editingAnnoId);
        if (idx !== -1) app.annotations[idx] = res.annotation;
        app.state = res.state;
        app.activeAnnoId = res.annotation.id;
        showToast("批注已更新");
      } else if (app.pendingSelection) {
        const res = await api("/api/annotations", {
          method: "POST",
          body: JSON.stringify({
            ...app.pendingSelection,
            comment,
            tag,
          }),
        });
        app.annotations.push(res.annotation);
        app.state = res.state;
        app.activeAnnoId = res.annotation.id;
        showToast("批注已保存");
      }

      window.getSelection()?.removeAllRanges();
      hideSelectionUI();
      if (app.filterTag && app.filterTag !== tag) app.filterTag = "";
      renderWorkspaceState();
      applyAllHighlights();
      renderAnnotationList();
    } catch (err) {
      showToast(`保存失败：${err.message}`, 3500);
    }
  }

  /* ---------- Annotations CRUD & Sidebar ---------- */

  async function loadAllAnnotations() {
    const data = await api("/api/annotations");
    app.annotations = data.annotations || [];
  }

  function renderAnnotationList() {
    const container = $("#anno-list");
    let list = app.annotations.slice();

    if (app.filterScope === "current" && app.currentFile) {
      list = list.filter((a) => a.file === app.currentFile);
    }
    if (app.filterStatus !== "all") {
      list = list.filter((a) => a.status === app.filterStatus);
    }
    const counts = new Map();
    for (const { tag } of list) counts.set(tag, (counts.get(tag) || 0) + 1);
    const filter = $("#filter-tag");
    const tags = projectTags();
    if (!tags.has(app.filterTag)) app.filterTag = "";
    filter.replaceChildren(new Option(`全部标签 (${list.length})`, ""));
    for (const tag of tags) {
      filter.add(new Option(`${tag} (${counts.get(tag) || 0})`, tag));
    }
    filter.value = app.filterTag;
    if (app.filterTag) {
      list = list.filter((a) => a.tag === app.filterTag);
    }

    // Sort by file order, then block_id, then created_at
    const fileOrder = new Map((app.state?.files || []).map((f, i) => [f.file, i]));
    list.sort((a, b) => {
      const fa = fileOrder.get(a.file) ?? 999;
      const fb = fileOrder.get(b.file) ?? 999;
      if (fa !== fb) return fa - fb;
      if (a.block_id !== b.block_id) return a.block_id.localeCompare(b.block_id);
      return (a.created_at || "").localeCompare(b.created_at || "");
    });

    const openTotal = app.annotations.filter((a) => a.status !== "resolved").length;
    const resolvedTotal = app.annotations.length - openTotal;
    $("#anno-count-summary").textContent = `${openTotal} 待处理 · ${resolvedTotal} 已解决`;

    if (!list.length) {
      container.innerHTML = `<div class="anno-empty">暂无匹配的批注<br />在正文中直接<b>划词</b>或点击段落右上角 <b>+ 批注</b> 即可添加</div>`;
      return;
    }

    container.innerHTML = list
      .map((a) => {
        const isResolved = a.status === "resolved";
        const isActive = a.id === app.activeAnnoId;
        const isOrphan = a.file === app.currentFile && app.orphanedIds.has(a.id);
        const filePrefix = app.filterScope === "all" ? `${escapeHtml(a.file)} · ` : "";
        return `
          <div class="anno-card ${isResolved ? "resolved" : ""} ${isActive ? "active" : ""}" data-card-id="${escapeHtml(a.id)}">
            <div class="anno-card-top">
              <div class="anno-badges">
                <span class="anno-tag" data-tag="${escapeHtml(a.tag || "")}">${escapeHtml(a.tag || "批注")}</span>
                <span class="anno-loc">${filePrefix}${escapeHtml(a.block_id)}</span>
                ${a.anchor_mode === "block" ? '<span class="mode-tag">整段</span>' : ""}
                ${isOrphan ? '<span class="anno-orphan-badge" title="原句可能已修改，但批注已完整保留">原文已变动</span>' : ""}
              </div>
            </div>
            ${a.quote ? `<div class="anno-quote">${escapeHtml(a.recoveredQuote || a.quote)}</div>` : ""}
            <div class="anno-comment">${escapeHtml(a.comment)}</div>
            <div class="anno-card-footer">
              <span>${escapeHtml((a.updated_at || "").replace("T", " ").slice(5, 16))}</span>
              <div class="anno-card-actions">
                <button type="button" data-action="edit">编辑</button>
                <button type="button" data-action="toggle">${isResolved ? "重开" : "已解决"}</button>
                <button type="button" class="danger" data-action="delete">删除</button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    container.querySelectorAll(".anno-card").forEach((card) => {
      const id = card.dataset.cardId;
      card.addEventListener("click", () => focusAnnotation(id, true));

      card.querySelectorAll("[data-action]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const anno = app.annotations.find((a) => a.id === id);
          if (!anno) return;
          const act = btn.dataset.action;
          if (act === "edit") {
            openComposerForEdit(anno, card.getBoundingClientRect());
          } else if (act === "toggle") {
            await toggleAnnotationStatus(anno);
          } else if (act === "delete") {
            await deleteAnnotation(anno);
          }
        });
      });
    });
  }

  async function toggleAnnotationStatus(anno) {
    const nextStatus = anno.status === "resolved" ? "open" : "resolved";
    try {
      const res = await api(`/api/annotations/${encodeURIComponent(anno.id)}`, {
        method: "PUT",
        body: JSON.stringify({ status: nextStatus }),
      });
      const idx = app.annotations.findIndex((a) => a.id === anno.id);
      if (idx !== -1) app.annotations[idx] = res.annotation;
      app.state = res.state;
      renderWorkspaceState();
      applyAllHighlights();
      renderAnnotationList();
      showToast(nextStatus === "resolved" ? "已标为已解决" : "已重新打开");
    } catch (err) {
      showToast(`更新失败：${err.message}`, 3500);
    }
  }

  async function deleteAnnotation(anno) {
    if (!confirm("确定删除这条批注吗？")) return;
    try {
      const res = await api(`/api/annotations/${encodeURIComponent(anno.id)}`, { method: "DELETE" });
      app.annotations = app.annotations.filter((a) => a.id !== anno.id);
      if (app.activeAnnoId === anno.id) app.activeAnnoId = null;
      app.state = res.state;
      renderWorkspaceState();
      applyAllHighlights();
      renderAnnotationList();
      showToast("批注已删除");
    } catch (err) {
      showToast(`删除失败：${err.message}`, 3500);
    }
  }

  async function focusAnnotation(annoId, scrollToDoc = true) {
    const anno = app.annotations.find((a) => a.id === annoId);
    if (!anno) return;
    app.activeAnnoId = annoId;

    if (anno.file !== app.currentFile) {
      await openDocument(anno.file, anno.block_id);
    }

    // Highlight active mark
    $$("mark.anno-mark").forEach((m) => m.classList.toggle("active", m.dataset.annoId === annoId));

    // Ensure right sidebar is open & card is visible
    $("#right-sidebar").classList.remove("collapsed");
    if (app.filterTag !== anno.tag) app.filterTag = "";
    if (app.filterStatus !== "all" && app.filterStatus !== anno.status) {
      app.filterStatus = "all";
      $("#filter-status").value = "all";
    }
    renderAnnotationList();

    const card = document.querySelector(`.anno-card[data-card-id="${CSS.escape(annoId)}"]`);
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });

    if (scrollToDoc) {
      const mark = document.querySelector(`mark.anno-mark[data-anno-id="${CSS.escape(annoId)}"]`);
      if (mark) {
        const hiddenPane = mark.closest(".lang-pane.hidden");
        if (hiddenPane) setCardView(hiddenPane.closest(".bilingual-card"), hiddenPane.dataset.lang);
        mark.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        scrollToBlock(anno.block_id);
      }
    }
  }

  function scrollToBlock(blockId) {
    const el = document.querySelector(`[data-block-wrapper="${CSS.escape(blockId)}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("block-flash");
    setTimeout(() => el.classList.remove("block-flash"), 1400);
  }

  /* ---------- Search ---------- */

  let searchTimer = null;
  function handleSearchInput() {
    const q = $("#search-input").value.trim();
    const dropdown = $("#search-results");
    clearTimeout(searchTimer);
    if (!q) {
      dropdown.classList.add("hidden");
      return;
    }
    searchTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/search?q=${encodeURIComponent(q)}`);
        const items = res.results || [];
        if (!items.length) {
          dropdown.innerHTML = '<div class="search-item"><div class="search-item-snippet">未找到匹配内容</div></div>';
        } else {
          dropdown.innerHTML = items
            .map(
              (h) => `
              <div class="search-item" data-file="${escapeHtml(h.file)}" data-block="${escapeHtml(h.block_id)}">
                <div class="search-item-meta">${escapeHtml(h.title)} · ${escapeHtml(h.block_id)}</div>
                <div class="search-item-snippet">${escapeHtml(h.snippet)}</div>
              </div>
            `
            )
            .join("");
          dropdown.querySelectorAll(".search-item[data-file]").forEach((el) => {
            el.addEventListener("click", () => {
              dropdown.classList.add("hidden");
              openDocument(el.dataset.file, el.dataset.block);
            });
          });
        }
        dropdown.classList.remove("hidden");
      } catch {
        dropdown.classList.add("hidden");
      }
    }, 220);
  }

  /* ---------- Export Modal ---------- */

  async function exportQuotes() {
    // Folder exports can include documents that haven't been opened this session.
    const docs = new Map();
    const quotes = {};
    for (const anno of app.annotations) {
      if (anno.anchor_mode !== "selection" || !anno.quote) continue;
      if (anno.recoveredQuote === undefined && !anno.quote.includes("$")) {
        if (!docs.has(anno.file)) {
          const doc = await api(`/api/document?file=${encodeURIComponent(anno.file)}`).catch(() => null);
          docs.set(anno.file, new Map(doc?.blocks.map(b => [b.block_id, b])));
        }
        const block = docs.get(anno.file).get(anno.block_id);
        const md = block?.md ?? (anno.lang === "zh" ? block?.zh_md : block?.en_md);
        if (md?.includes("$")) {
          const template = document.createElement("template");
          template.innerHTML = renderMarkdownWithMath(md);
          anno.recoveredQuote = legacyMathAnchor(indexContent(template.content), anno)?.quote ?? null;
        }
      }
      if (anno.recoveredQuote) quotes[anno.id] = { original: anno.quote, quote: anno.recoveredQuote };
    }
    return quotes;
  }

  async function requestExport(save) {
    const status = app.exportStatus;
    const quotes = await exportQuotes();
    if (!save && !Object.keys(quotes).length) return api(`/api/export?status=${status}`);
    return api(save ? "/api/export/save" : "/api/export", {
      method: "POST", body: JSON.stringify({ status, quotes }),
    });
  }

  async function refreshExportPreview() {
    const status = app.exportStatus;
    const actions = $$("#modal-export .export-actions button");
    actions.forEach(button => button.disabled = true);
    $("#export-preview").value = "";
    try {
      const data = await requestExport(false);
      if (status !== app.exportStatus) return;
      $("#export-preview").value = data.markdown || "";
      actions.forEach(button => button.disabled = false);
    } catch (err) {
      showToast(err.message === "未知接口" ? "请重启阅读器服务后再导出含旧公式批注的清单" : `导出预览失败：${err.message}`, 4500);
    }
  }

  function openModal(id) {
    $(`#${id}`).classList.remove("hidden");
  }
  function closeModal(id) {
    $(`#${id}`).classList.add("hidden");
  }

  /* ---------- Event Binding ---------- */

  function bindEvents() {
    bindStorageDialog();
    // Sidebar toggles
    $("#btn-toggle-left").addEventListener("click", () => $("#left-sidebar").classList.toggle("collapsed"));
    $("#btn-toggle-right").addEventListener("click", () => $("#right-sidebar").classList.toggle("collapsed"));

    // Left tabs
    $$(".sidebar-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        $$(".sidebar-tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        const which = tab.dataset.ltab;
        $("#left-files-pane").classList.toggle("hidden", which !== "files");
        $("#left-outline-pane").classList.toggle("hidden", which !== "outline");
      });
    });

    // Only an explicit global language choice resets individual card views.
    $$("#bilingual-controls button").forEach((btn) => {
      btn.addEventListener("click", () => {
        savePreferences({ bilingual_view: btn.dataset.biview });
        updateBilingualVisibility();
      });
    });
    $("#doc-article").addEventListener("click", (e) => {
      const button = e.target.closest(".block-view button[data-block-view]");
      if (button) setCardView(button.closest(".bilingual-card"), button.dataset.blockView);
    });

    // Font, Width, Theme
    $("#btn-font-dec").addEventListener("click", () => {
      savePreferences({ font_size: Math.max(13, (app.prefs.font_size || 16) - 1) });
    });
    $("#btn-font-inc").addEventListener("click", () => {
      savePreferences({ font_size: Math.min(22, (app.prefs.font_size || 16) + 1) });
    });
    bindWidthControl();
    $("#btn-theme").addEventListener("click", () => {
      const next = THEMES[(THEMES.indexOf(app.prefs.theme || "paper") + 1) % THEMES.length];
      savePreferences({ theme: next });
    });

    // Open project modal & pickers
    $("#btn-open-project").addEventListener("click", () => {
      $("#input-open-path").value = app.state?.source_path || "";
      openModal("modal-open");
    });
    $("#btn-empty-open-modal").addEventListener("click", () => openModal("modal-open"));
    $("#btn-empty-pick-dir").addEventListener("click", () => pickAndOpen("dir"));
    $("#btn-empty-pick-file").addEventListener("click", () => pickAndOpen("file"));
    $("#btn-modal-pick-dir").addEventListener("click", () => pickAndOpen("dir"));
    $("#btn-modal-pick-file").addEventListener("click", () => pickAndOpen("file"));
    $("#btn-open-path-go").addEventListener("click", () => {
      const p = $("#input-open-path").value.trim();
      if (p) {
        closeModal("modal-open");
        openProjectPath(p);
      }
    });
    $("#input-open-path").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("#btn-open-path-go").click();
    });

    // Right sidebar filters
    $$("[data-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("[data-scope]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        app.filterScope = btn.dataset.scope;
        renderAnnotationList();
      });
    });
    $("#filter-status").addEventListener("change", (e) => {
      app.filterStatus = e.target.value;
      renderAnnotationList();
    });
    $("#filter-tag").addEventListener("change", (e) => {
      app.filterTag = e.target.value;
      renderAnnotationList();
    });

    // Selection & Composer
    document.addEventListener("mouseup", (e) => setTimeout(() => handleSelectionMouseUp(e), 10));
    $("#selection-fab").addEventListener("mousedown", (e) => e.preventDefault());
    $("#selection-fab").addEventListener("click", () => {
      if (!app.candidate) return;
      const fabRect = $("#selection-fab").getBoundingClientRect();
      chooseAnchor(app.candidate, fabRect);
    });

    $("#btn-reselect").addEventListener("click", startReselection);
    $("#btn-reselect-cancel").addEventListener("click", cancelReselection);
    $("#custom-tag").addEventListener("input", updateTagButtons);
    $("#composer-tags").addEventListener("click", (e) => {
      const pill = e.target.closest(".tag-pill");
      if (!pill) return;
      app.selectedTag = pill.dataset.tag;
      $("#custom-tag").value = "";
      updateTagButtons();
    });
    $("#btn-composer-cancel").addEventListener("click", hideSelectionUI);
    $("#btn-composer-save").addEventListener("click", saveComposer);
    $("#composer-popover").addEventListener("keydown", (e) => {
      if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        saveComposer();
      }
    });

    // Search
    $("#search-input").addEventListener("input", handleSearchInput);
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-box")) {
        $("#search-results").classList.add("hidden");
      }
    });

    // Export modal
    $("#btn-export").addEventListener("click", () => {
      if (!app.state?.opened) {
        showToast("请先打开文档");
        return;
      }
      openModal("modal-export");
      refreshExportPreview();
    });
    $$("#export-status-group button").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#export-status-group button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        app.exportStatus = btn.dataset.estatus;
        refreshExportPreview();
      });
    });
    $("#btn-export-copy").addEventListener("click", async () => {
      const txt = $("#export-preview").value;
      try {
        await navigator.clipboard.writeText(txt);
        showToast("已复制到剪贴板");
      } catch {
        $("#export-preview").select();
        document.execCommand("copy");
        showToast("已复制到剪贴板");
      }
    });
    $("#btn-export-save-disk").addEventListener("click", async () => {
      if (!$("#export-preview").value) return;
      try {
        const res = await requestExport(true);
        showToast(`已保存：${res.saved_path}`, 3200);
      } catch (err) {
        showToast(`保存失败：${err.message}`, 3500);
      }
    });
    $("#btn-export-download").addEventListener("click", () => {
      const markdown = $("#export-preview").value;
      if (!markdown) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
      link.download = "review_checklist.md";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });

    // Close modals
    $$(".modal-close").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });
    $$(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.classList.add("hidden");
      });
    });

    // Global Escape
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.isComposing) {
        if (app.reselecting) cancelReselection();
        else hideSelectionUI();
        closeModal("modal-open");
        closeModal("modal-export");
      }
    });
  }

  /* ---------- Init ---------- */
  bindEvents();
  loadInitialState();
})();
