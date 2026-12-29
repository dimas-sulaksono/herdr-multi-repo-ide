import { div, image } from "gpui-kit";
import { Input, h_flex, v_flex } from "gpui-base";

export const withAlpha = (color, aa) => {
  const s = String(color ?? "");
  return s.startsWith("#") && s.length >= 7 ? `${s.slice(0, 7)}${aa}` : s;
};

export const PDF_CACHE_DIR = "cache/pdf-preview";
export const OFFICE_CACHE_DIR = "cache/office-preview";
export const IMAGE_CACHE_DIR = "cache/image-preview";

export function isDelimited(path) {
  return /\.(csv|tsv)$/i.test(String(path ?? ""));
}

export function isPdf(path) {
  return /\.pdf$/i.test(String(path ?? ""));
}

export function isXlsx(path) {
  return /\.xlsx$/i.test(String(path ?? ""));
}

export function isDocx(path) {
  return /\.docx$/i.test(String(path ?? ""));
}

export function isImage(path) {
  return /\.(png|svg|jpe?g|webp|gif)$/i.test(String(path ?? ""));
}

export function isOfficeOrPdf(path) {
  return isPdf(path) || isXlsx(path) || isDocx(path) || isImage(path);
}

export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function delimiterOf(path) {
  return /\.tsv$/i.test(String(path ?? "")) ? "\t" : ",";
}

export function parseDelimited(text, delimiter, maxRows = 500) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  let totalRows = 0;

  const pushCell = () => {
    row.push(cell);
    cell = "";
  };
  const pushRow = () => {
    if (row.length === 1 && row[0] === "" && cell === "") {
      row = [];
      return;
    }
    pushCell();
    totalRows += 1;
    if (rows.length < maxRows + 1) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRow();
    } else if (ch === "\n") {
      pushRow();
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) pushRow();

  const headers = rows.shift() ?? [];
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 0);
  const colWidths = [];
  for (let c = 0; c < colCount; c++) {
    let maxLen = String(headers[c] ?? "").length;
    for (let r = 0; r < Math.min(rows.length, 100); r++) {
      const len = String(rows[r][c] ?? "").length;
      if (len > maxLen) maxLen = len;
    }
    colWidths.push(Math.max(72, Math.min(280, Math.round(maxLen * 7.6 + 22))));
  }

  return {
    headers,
    rows,
    colCount,
    colWidths,
    totalRows: Math.max(0, totalRows - 1),
    truncated: totalRows - 1 > maxRows,
    delimiter: delimiter === "\t" ? "TSV" : "CSV",
  };
}

export function tablePreview(table, t, sheetCtx = null) {
  const totalWidth = Math.max(300, table.colWidths.reduce((s, w) => s + w, 0));
  const sheetBar = sheetCtx && sheetCtx.sheets?.length > 1
    ? h_flex()
        .id("multi-repo-explorer-sheet-tabs")
        .h(32)
        .flex_none()
        .px(8)
        .gap(4)
        .items_center()
        .bg(t.raised)
        .border_b(1)
        .border_color(t.border)
        .overflow_x_scrollbar()
        .children(
          sheetCtx.sheets.map((sh, i) => {
            const active = i === sheetCtx.active;
            return div()
              .id(`bfp-sheet-${i}`)
              .h(22)
              .px(10)
              .flex_none()
              .flex()
              .items_center()
              .rounded(5)
              .text_size(11.5)
              .cursor_pointer()
              .when(active, (el) => el.bg(t.selected).font_medium().text_color(t.foreground))
              .when(!active, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
              .on_click((_e, cx) => sheetCtx.onSelect(i, cx))
              .child(sh.name || `Sheet ${i + 1}`);
          }),
        )
    : null;
  const cellEl = (text, width, isHeader) =>
    div()
      .w(width)
      .flex_none()
      .px(10)
      .py(isHeader ? 7 : 5)
      .truncate()
      .border_r(1)
      .border_color(t.border)
      .text_size(12)
      .when(isHeader, (el) => el.font_semibold().text_color(t.foreground))
      .when(!isHeader, (el) => el.text_color(t.foreground))
      .tooltip(String(text ?? ""))
      .child(String(text ?? ""));

  const headerRow = h_flex()
    .w(totalWidth)
    .flex_none()
    .bg(t.raised)
    .border_b(1)
    .border_color(t.border)
    .children(table.colWidths.map((w, c) => cellEl(table.headers[c] ?? `Col ${c + 1}`, w, true)));

  const bodyRows = table.rows.map((r, ri) =>
    h_flex()
      .w(totalWidth)
      .flex_none()
      .border_b(1)
      .border_color(withAlpha(t.border, "80"))
      .when(ri % 2 === 1, (el) => el.bg(withAlpha(t.raised, "55")))
      .children(table.colWidths.map((w, c) => cellEl(r[c] ?? "", w, false))),
  );

  return v_flex()
    .id("multi-repo-explorer-table")
    .flex_1()
    .min_h(0)
    .when(Boolean(sheetBar), (el) => el.child(sheetBar))
    .child(
      div()
        .id("multi-repo-explorer-table-x")
        .flex_1()
        .min_h(0)
        .overflow_x_scrollbar()
        .child(
          v_flex()
            .w(totalWidth)
            .h_full()
            .min_h(0)
            .child(headerRow)
            .child(
              v_flex()
                .id("multi-repo-explorer-table-y")
                .flex_1()
                .min_h(0)
                .overflow_y_scrollbar()
                .children(bodyRows),
            ),
        ),
    )
    .child(
      h_flex()
        .h(26)
        .flex_none()
        .px(12)
        .gap(10)
        .items_center()
        .border_t(1)
        .border_color(t.border)
        .text_size(11)
        .text_color(t.dim)
        .child(`${table.delimiter} · ${table.totalRows} rows × ${table.colCount} cols`)
        .when(table.truncated, (el) => el.child(`(showing first ${table.rows.length} rows)`)),
    );
}

export function pdfCacheKey(fullPath, statText) {
  const input = `${fullPath}|${statText}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function findPdfMatches(pdf, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return { query: "", totalMatches: 0, pageIndices: [], counts: {} };
  const pageIndices = [];
  const counts = {};
  let totalMatches = 0;
  // Prefer full-document text index (v3) so unrendered pages are searchable too.
  const texts = Array.isArray(pdf.texts) && pdf.texts.length
    ? pdf.texts
    : (pdf.pages ?? []).map((pg) => String(pg.text ?? ""));
  texts.forEach((raw, idx) => {
    const hay = String(raw ?? "").toLowerCase();
    if (!hay) return;
    let count = 0;
    let pos = 0;
    while ((pos = hay.indexOf(q, pos)) !== -1) {
      count += 1;
      pos += q.length;
    }
    if (count > 0) {
      pageIndices.push(idx);
      counts[idx] = count;
      totalMatches += count;
    }
  });
  return { query: q, totalMatches, pageIndices, counts };
}

export function pdfPreview(pdf, t, zoom = 1, onZoom = () => {}, search = null, onLoadMore = null) {
  const pct = Math.round(zoom * 100);
  const clamp = (v) => Math.max(0.5, Math.min(2.5, v));
  const matches = search ? findPdfMatches(pdf, search.query) : { query: "", totalMatches: 0, pageIndices: [], counts: {} };
  const activeIdx = matches.pageIndices.length ? (search.activeMatch % matches.pageIndices.length + matches.pageIndices.length) % matches.pageIndices.length : 0;
  const activePageIdx = matches.pageIndices.length ? matches.pageIndices[activeIdx] : -1;
  const remaining = Math.max(0, (pdf.total ?? 0) - (pdf.rendered ?? 0));
  const btn = (id, label, title, onClick) =>
    div()
      .id(id)
      .h(22)
      .min_w(24)
      .px(6)
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_size(11.5)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(title)
      .on_click(onClick)
      .child(label);

  const matchLabel = matches.query
    ? matches.totalMatches === 0
      ? "No matches"
      : `${matches.totalMatches} match${matches.totalMatches === 1 ? "" : "es"} on ${matches.pageIndices.length}p (${activeIdx + 1}/${matches.pageIndices.length})`
    : "";

  const toolbar = h_flex()
    .h(38)
    .flex_none()
    .px(10)
    .gap(6)
    .items_center()
    .bg(t.raised)
    .border_b(1)
    .border_color(t.border)
    .child(btn("bfp-pdf-zoom-out", "−", "Zoom out (50%–250%)", (_e, cx) => onZoom(clamp(zoom / 1.15), cx)))
    .child(btn("bfp-pdf-zoom-reset", `${pct}%`, "Reset zoom to 100%", (_e, cx) => onZoom(1, cx)))
    .child(btn("bfp-pdf-zoom-in", "+", "Zoom in (50%–250%)", (_e, cx) => onZoom(clamp(zoom * 1.15), cx)))
    .when(Boolean(search), (el) =>
      el
        .child(div().w(1).h(16).bg(t.border).flex_none().mx(2))
        .child(
          div()
            .w(150)
            .flex_none()
            .child(Input.new(search.inputState).h(24).text_size(12)),
        )
        .when(Boolean(matches.query), (sEl) =>
          sEl
            .child(div().flex_none().text_size(11).text_color(matches.totalMatches ? t.accent : t.dim).child(matchLabel))
            .when(matches.pageIndices.length > 0, (navEl) =>
              navEl
                .child(btn("bfp-pdf-prev", "↑", "Previous matching page", (_e, cx) => search.step(-1, matches.pageIndices, cx)))
                .child(btn("bfp-pdf-next", "↓", "Next matching page", (_e, cx) => search.step(1, matches.pageIndices, cx))),
            )
            .child(btn("bfp-pdf-clear", "×", "Clear search", (_e, cx) => search.clear(cx))),
        ),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_right()
        .text_size(11)
        .text_color(t.dim)
        .child(remaining > 0 ? `${pdf.rendered}/${pdf.total}p` : `${pdf.total}p`),
    );

  const loadMoreRow = remaining > 0 && onLoadMore
    ? h_flex()
        .flex_none()
        .gap(8)
        .py(8)
        .items_center()
        .justify_center()
        .child(
          div()
            .id("bfp-pdf-load-next")
            .h(28)
            .px(14)
            .flex()
            .items_center()
            .rounded(6)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .text_size(12)
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => onLoadMore(Math.min(30, remaining), cx))
            .child(pdf.loadingMore ? "Rendering…" : `Load next ${Math.min(30, remaining)} pages (${remaining} left)`),
        )
        .when(remaining > 30, (el) =>
          el.child(
            div()
              .id("bfp-pdf-load-all")
              .h(28)
              .px(12)
              .flex()
              .items_center()
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .text_size(12)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => onLoadMore(remaining, cx))
              .child("Load all"),
          ),
        )
    : null;

  return v_flex()
    .id("multi-repo-explorer-pdf-wrap")
    .flex_col()
    .flex_1()
    .min_h(0)
    .on_pinch((e, cx) => {
      cx.stop_propagation();
      const factor = Math.max(0.5, Math.min(2, 1 + (e.delta ?? 0)));
      onZoom(clamp(zoom * factor), cx);
    })
    .on_scroll_wheel((e, cx) => {
      if (!e.modifiers?.control) return;
      cx.stop_propagation();
      const dy = e.delta?.y ?? (e.delta_lines?.y ?? 0) * 16;
      onZoom(clamp(zoom * Math.exp(-dy * 0.008)), cx);
    })
    .child(toolbar)
    .child(
      v_flex()
        .id("multi-repo-explorer-pdf")
        .flex_1()
        .min_h(0)
        .overflow_y_scroll()
        .overflow_x_scroll()
        .when(Boolean(search?.scroll), (el) => el.track_scroll(search.scroll))
        .p(16)
        .gap(16)
        .items_center()
        .children(
          pdf.pages.map((pg) => {
            const idx = pg.page - 1;
            const count = matches.counts[idx] ?? 0;
            const isCurrent = idx === activePageIdx;
            return v_flex()
              .flex_none()
              .gap(6)
              .items_center()
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(div().text_size(11).text_color(count ? (isCurrent ? t.accent : t.foreground) : t.dim).child(`Page ${pg.page} / ${pdf.total}`))
                  .when(count > 0, (el) =>
                    el.child(
                      div()
                        .px(6)
                        .py(1)
                        .rounded(4)
                        .bg(withAlpha(t.accent, isCurrent ? "38" : "20"))
                        .text_size(10.5)
                        .text_color(t.accent)
                        .child(`${count} match${count === 1 ? "" : "es"}`),
                    ),
                  ),
              )
              .child(
                div()
                  .flex_none()
                  .rounded(6)
                  .overflow_hidden()
                  .border_1()
                  .border_color(isCurrent ? t.accent : count ? withAlpha(t.accent, "88") : t.border)
                  .child(image(`${PDF_CACHE_DIR}/${pdf.key}/${pg.file}`).w(pg.w * zoom).h(pg.h * zoom).flex_none()),
              );
          }),
        )
        .when(Boolean(loadMoreRow), (el) => el.child(loadMoreRow)),
    );
}

export function imagePreview(img, t, zoom = 1, onZoom = () => {}, opts = null) {
  const pad = 20;
  const availW = opts?.viewportW > pad * 2 ? opts.viewportW - pad * 2 : 0;
  const availH = opts?.viewportH > pad * 2 ? opts.viewportH - pad * 2 : 0;
  const clamp = (v) => Math.max(0.1, Math.min(3.0, v));
  const fitZoom = img.w && availW > 0 ? Math.max(0.05, Math.min(3.0, availW / img.w)) : null;
  const isFit = Boolean(opts?.fit);
  const activeZoom = isFit && fitZoom ? fitZoom : zoom;
  const pct = Math.round(activeZoom * 100);
  const btn = (id, label, title, onClick, active = false) =>
    div()
      .id(id)
      .h(22)
      .min_w(24)
      .px(6)
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_size(11.5)
      .cursor_pointer()
      .when(active, (el) => el.bg(t.selected).font_medium().text_color(t.foreground))
      .when(!active, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(title)
      .on_click(onClick)
      .child(label);

  const dims = img.w && img.h ? `${img.w} × ${img.h} px` : "";
  const size = formatBytes(img.bytes);
  const meta = [img.ext ? img.ext.toUpperCase() : "", dims, size].filter(Boolean).join(" · ");

  const toolbar = h_flex()
    .h(38)
    .flex_none()
    .px(10)
    .gap(6)
    .items_center()
    .bg(t.raised)
    .border_b(1)
    .border_color(t.border)
    .child(btn("bfp-img-zoom-out", "−", "Zoom out (10%–300%)", (_e, cx) => onZoom(clamp(activeZoom / 1.15), cx)))
    .child(btn("bfp-img-zoom-reset", `${pct}%`, "Reset zoom to 100%", (_e, cx) => onZoom(1, cx)))
    .child(btn("bfp-img-zoom-in", "+", "Zoom in (10%–300%)", (_e, cx) => onZoom(clamp(activeZoom * 1.15), cx)))
    .when(Boolean(opts?.onFit), (el) =>
      el
        .child(div().w(1).h(16).bg(t.border).flex_none().mx(2))
        .child(btn("bfp-img-zoom-fit", "Fit", "Fit image to tab width", (_e, cx) => opts.onFit(!isFit, cx), isFit)),
    );

  const drawW = img.w ? img.w * activeZoom : 560 * activeZoom;
  const drawH = img.w && img.h ? img.h * activeZoom : null;
  const overflowsX = availW <= 0 || drawW > availW;
  const overflowsY = availH <= 0 || (drawH !== null && drawH > availH);

  return v_flex()
    .id("multi-repo-explorer-image-wrap")
    .flex_col()
    .flex_1()
    .min_h(0)
    .min_w(0)
    .on_pinch((e, cx) => {
      cx.stop_propagation();
      const factor = Math.max(0.5, Math.min(2, 1 + (e.delta ?? 0)));
      onZoom(clamp(activeZoom * factor), cx);
    })
    .on_scroll_wheel((e, cx) => {
      if (!e.modifiers?.control) return;
      cx.stop_propagation();
      const dy = e.delta?.y ?? (e.delta_lines?.y ?? 0) * 16;
      onZoom(clamp(activeZoom * Math.exp(-dy * 0.008)), cx);
    })
    .child(toolbar)
    .child(
      v_flex()
        .id("multi-repo-explorer-image")
        .flex_1()
        .min_h(0)
        .min_w(0)
        .overflow_y_scroll()
        .overflow_x_scroll()
        .p(pad)
        .when(overflowsX, (el) => el.items_start())
        .when(!overflowsX, (el) => el.items_center())
        .when(overflowsY, (el) => el.justify_start())
        .when(!overflowsY, (el) => el.justify_center())
        .when(Boolean(opts?.onResize), (el) => el.on_size_change((sz, cx) => opts.onResize(sz, cx)))
        .child(
          div()
            .flex_none()
            .rounded(6)
            .overflow_hidden()
            .border_1()
            .border_color(t.border)
            .child(
              image(img.src)
                .w(drawW)
                .when(Boolean(drawH), (el) => el.h(drawH))
                .flex_none(),
            ),
        ),
    )
    .child(
      h_flex()
        .h(26)
        .flex_none()
        .px(12)
        .items_center()
        .border_t(1)
        .border_color(t.border)
        .text_size(11)
        .text_color(t.dim)
        .child(meta || "Image"),
    );
}
