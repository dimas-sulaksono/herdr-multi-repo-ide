import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { withAlpha } from "./table-pdf.js";

export const GRAPH_LOG_FORMAT = "%H%x1f%h%x1f%P%x1f%D%x1f%an%x1f%ar%x1f%ai%x1f%s%x1e";
export const COMMIT_DETAIL_FORMAT = "%H%x1f%h%x1f%P%x1f%D%x1f%an%x1f%ae%x1f%ar%x1f%ai%x1f%B%x1e";
export const DEFAULT_GRAPH_LIMIT = 40;

const LANE_W = 14;
const ROW_H = 26;
const DOT_S = 7;

export function parseRefs(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return [];
  const out = [];
  for (const part of s.split(",")) {
    const token = part.trim();
    if (!token) continue;
    if (token.startsWith("HEAD -> ")) {
      out.push({ label: token.slice(8).trim(), kind: "local", head: true });
    } else if (token === "HEAD") {
      out.push({ label: "HEAD", kind: "head", head: true });
    } else if (token.startsWith("tag: ")) {
      out.push({ label: token.slice(5).trim(), kind: "tag", head: false });
    } else if (token.includes("/")) {
      out.push({ label: token, kind: "remote", head: false });
    } else {
      out.push({ label: token, kind: "local", head: false });
    }
  }
  return out;
}

export function parseGraphLog(stdout) {
  const records = String(stdout ?? "").split("\x1e");
  const commits = [];
  for (const rec of records) {
    const trimmed = rec.replace(/^[\r\n]+/, "");
    if (!trimmed) continue;
    const parts = trimmed.split("\x1f");
    if (parts.length < 8) continue;
    const [hash, shortHash, parentsRaw, decorateRaw, author, relTime, date, ...subjectParts] = parts;
    if (!hash) continue;
    commits.push({
      hash: hash.trim(),
      shortHash: shortHash.trim(),
      parents: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/).filter(Boolean) : [],
      refs: parseRefs(decorateRaw),
      author: author.trim(),
      relTime: relTime.trim(),
      date: date.trim(),
      subject: subjectParts.join(" ").replace(/[\r\n]+/g, " ").trim(),
    });
  }
  return assignLanes(commits);
}

export function assignLanes(commits) {
  // Maintain active branch-tip hashes in lanes array; null = free slot.
  const lanes = [];
  const laneColors = [];
  let nextColor = 0;
  let maxLanes = 1;

  const allocColor = () => {
    const c = nextColor;
    nextColor += 1;
    return c;
  };

  const rows = commits.map((commit) => {
    const activeBefore = lanes.map((h, i) => (h ? { lane: i, color: laneColors[i] ?? i } : null)).filter(Boolean);
    let lane = lanes.indexOf(commit.hash);
    let colorIdx;
    if (lane === -1) {
      lane = lanes.indexOf(null);
      if (lane === -1) lane = lanes.length;
      lanes[lane] = commit.hash;
      colorIdx = allocColor();
      laneColors[lane] = colorIdx;
    } else {
      colorIdx = laneColors[lane] ?? lane;
    }

    // Any other lane also expecting this commit merges into `lane`.
    const mergesIn = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (i !== lane && lanes[i] === commit.hash) {
        mergesIn.push({ from: i, color: laneColors[i] ?? i });
        lanes[i] = null;
      }
    }

    const forksOut = [];
    if (commit.parents.length === 0) {
      lanes[lane] = null;
    } else {
      lanes[lane] = commit.parents[0];
      for (let p = 1; p < commit.parents.length; p += 1) {
        const parentHash = commit.parents[p];
        let target = lanes.indexOf(parentHash);
        if (target === -1) {
          target = lanes.indexOf(null);
          if (target === -1) target = lanes.length;
          lanes[target] = parentHash;
          laneColors[target] = allocColor();
        }
        forksOut.push({ to: target, color: laneColors[target] ?? target });
      }
    }

    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      laneColors.pop();
    }

    const activeAfter = lanes.map((h, i) => (h ? { lane: i, color: laneColors[i] ?? i } : null)).filter(Boolean);
    const localMax = Math.max(
      lane + 1,
      ...activeBefore.map((a) => a.lane + 1),
      ...activeAfter.map((a) => a.lane + 1),
      ...mergesIn.map((m) => m.from + 1),
      ...forksOut.map((f) => f.to + 1),
    );
    if (localMax > maxLanes) maxLanes = localMax;

    return {
      ...commit,
      lane,
      colorIdx,
      activeBefore,
      activeAfter,
      mergesIn,
      forksOut,
    };
  });

  return { commits: rows, maxLanes: Math.min(8, maxLanes) };
}

export function laneColor(idx, t) {
  const palette = [
    t.accent ?? "#5aa9ff",
    t.ansi2 ?? "#5bd18a",
    t.ansi5 ?? "#b88cff",
    t.ansi3 ?? "#e8b45a",
    t.ansi6 ?? "#58c9d6",
    t.ansi1 ?? "#f07178",
  ];
  return palette[Math.abs(Number(idx) || 0) % palette.length];
}

export function refColor(kind, t) {
  if (kind === "remote") return t.ansi5 ?? t.accent;
  if (kind === "tag") return t.ansi2 ?? t.accent;
  if (kind === "head") return t.ansi3 ?? t.accent;
  return t.accent;
}

export function parseCommitDetail(stdout) {
  const text = String(stdout ?? "");
  const sepIdx = text.indexOf("\x1e");
  if (sepIdx < 0) return null;
  const header = text.slice(0, sepIdx).replace(/^[\r\n]+/, "");
  const body = text.slice(sepIdx + 1);
  const parts = header.split("\x1f");
  if (parts.length < 9) return null;
  const [hash, shortHash, parentsRaw, decorateRaw, author, email, relTime, date, ...msgParts] = parts;

  const files = [];
  let add = 0;
  let del = 0;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    const binary = m[1] === "-";
    const fa = binary ? 0 : Number(m[1]) || 0;
    const fd = binary ? 0 : Number(m[2]) || 0;
    add += fa;
    del += fd;
    files.push({ path: m[3].trim(), add: fa, del: fd, binary });
  }

  return {
    hash: hash.trim(),
    shortHash: shortHash.trim(),
    parents: parentsRaw.trim() ? parentsRaw.trim().split(/\s+/).filter(Boolean) : [],
    refs: parseRefs(decorateRaw),
    author: author.trim(),
    email: email.trim(),
    relTime: relTime.trim(),
    date: date.trim(),
    message: msgParts.join("\x1f").trim(),
    files,
    add,
    del,
  };
}

export function githubCommitUrl(remoteUrl, hash) {
  const s = String(remoteUrl ?? "").trim();
  const h = String(hash ?? "").trim();
  if (!s || !h) return null;
  let match = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/i.exec(s);
  if (!match) match = /^https?:\/\/github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/i.exec(s);
  if (!match) return null;
  return `https://github.com/${match[1]}/${match[2]}/commit/${h}`;
}

function refBadge(ref, t, maxW = 86) {
  const c = refColor(ref.kind, t);
  return div()
    .flex_none()
    .max_w(maxW)
    .h(16)
    .px(5)
    .flex()
    .items_center()
    .rounded(8)
    .bg(withAlpha(c, "28"))
    .border_1()
    .border_color(withAlpha(c, "70"))
    .text_size(9.5)
    .font_medium()
    .text_color(c)
    .truncate()
    .child(ref.head && ref.kind === "local" ? `● ${ref.label}` : ref.label);
}

function laneGraphic(commit, visibleLanes, t) {
  const count = Math.max(1, visibleLanes);
  const totalW = count * LANE_W;
  const cx = (laneIdx) => laneIdx * LANE_W + Math.floor(LANE_W / 2);
  const dotColor = laneColor(commit.colorIdx, t);

  const el = div()
    .relative()
    .w(totalW)
    .h(ROW_H)
    .flex_none();

  // Vertical segments entering from top (activeBefore)
  for (const seg of commit.activeBefore) {
    if (seg.lane >= count) continue;
    el.child(
      div()
        .absolute()
        .left(cx(seg.lane) - 1)
        .top(0)
        .w(2)
        .h(Math.floor(ROW_H / 2))
        .bg(withAlpha(laneColor(seg.color, t), "bb")),
    );
  }

  // Vertical segments exiting to bottom (activeAfter)
  for (const seg of commit.activeAfter) {
    if (seg.lane >= count) continue;
    el.child(
      div()
        .absolute()
        .left(cx(seg.lane) - 1)
        .top(Math.floor(ROW_H / 2))
        .w(2)
        .h(Math.ceil(ROW_H / 2))
        .bg(withAlpha(laneColor(seg.color, t), "bb")),
    );
  }

  // Horizontal connectors for merges arriving from another lane
  for (const m of commit.mergesIn) {
    if (m.from >= count || commit.lane >= count) continue;
    const x1 = Math.min(cx(m.from), cx(commit.lane));
    const x2 = Math.max(cx(m.from), cx(commit.lane));
    el.child(
      div()
        .absolute()
        .left(x1)
        .top(Math.floor(ROW_H / 2) - 1)
        .w(Math.max(2, x2 - x1))
        .h(2)
        .bg(withAlpha(laneColor(m.color, t), "bb")),
    );
  }

  // Horizontal connectors for branches/parents forking out
  for (const f of commit.forksOut) {
    if (f.to >= count || commit.lane >= count) continue;
    const x1 = Math.min(cx(f.to), cx(commit.lane));
    const x2 = Math.max(cx(f.to), cx(commit.lane));
    el.child(
      div()
        .absolute()
        .left(x1)
        .top(Math.floor(ROW_H / 2) - 1)
        .w(Math.max(2, x2 - x1))
        .h(2)
        .bg(withAlpha(laneColor(f.color, t), "bb")),
    );
  }

  // Commit dot
  if (commit.lane < count) {
    const isHead = commit.refs.some((r) => r.head);
    el.child(
      div()
        .absolute()
        .left(cx(commit.lane) - Math.floor(DOT_S / 2))
        .top(Math.floor((ROW_H - DOT_S) / 2))
        .size(DOT_S)
        .rounded_full()
        .bg(isHead ? t.background : dotColor)
        .border_2()
        .border_color(dotColor),
    );
  }

  return el;
}

export function graphSection(state, t, handlers) {
  const { open, repoName, repos, pickerOpen, commits, maxLanes, selectedHash, loading, busyOp, hasMore, error, height, resizing } = state;
  const visibleLanes = Math.max(1, Math.min(5, maxLanes ?? 1));
  const panelH = Math.max(120, Math.min(720, Number(height) || 280));

  const iconBtn = (id, label, tooltip, onClick, disabled = false) =>
    div()
      .id(id)
      .h(20)
      .min_w(20)
      .px(3)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .text_size(11.5)
      .text_color(disabled ? t.dim : t.muted)
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick))
      .tooltip(tooltip)
      .child(label);

  const header = h_flex()
    .id("bfp-graph-header")
    .h(32)
    .flex_none()
    .px(8)
    .gap(5)
    .items_center()
    .border_t(1)
    .border_b(open ? 1 : 0)
    .border_color(t.border)
    .bg(t.raised)
    .child(
      h_flex()
        .id("bfp-graph-toggle")
        .gap(5)
        .items_center()
        .cursor_pointer()
        .on_click((_e, cx) => handlers.onToggle(cx))
        .child(div().text_size(10).text_color(t.dim).child(open ? "▾" : "▸"))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Graph")),
    )
    .when(Boolean(repoName), (el) =>
      el.child(
        div()
          .id("bfp-graph-repo-pick")
          .flex_1()
          .min_w(0)
          .h(20)
          .px(5)
          .flex()
          .items_center()
          .rounded(4)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip("Switch repository for Git Graph")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            handlers.onTogglePicker(cx);
          })
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(repoName)),
      ),
    )
    .when(!repoName, (el) => el.child(div().flex_1()))
    .child(iconBtn("bfp-graph-fetch", busyOp === "fetch" ? "…" : "↓", "Fetch", (_e, cx) => { cx.stop_propagation(); handlers.onGitOp("fetch", cx); }, Boolean(busyOp)))
    .child(iconBtn("bfp-graph-pull", busyOp === "pull" ? "…" : "↙", "Pull (--ff-only)", (_e, cx) => { cx.stop_propagation(); handlers.onGitOp("pull", cx); }, Boolean(busyOp)))
    .child(iconBtn("bfp-graph-push", busyOp === "push" ? "…" : "↑", "Push", (_e, cx) => { cx.stop_propagation(); handlers.onGitOp("push", cx); }, Boolean(busyOp)))
    .child(iconBtn("bfp-graph-refresh", "↻", "Refresh graph", (_e, cx) => { cx.stop_propagation(); handlers.onRefresh(cx); }, Boolean(loading)));

  if (!open) return v_flex().flex_none().child(header);

  const picker = pickerOpen && repos.length > 0
    ? v_flex()
        .id("bfp-graph-repo-list")
        .flex_none()
        .max_h(160)
        .overflow_y_scrollbar()
        .p(4)
        .gap(1)
        .bg(t.popover ?? t.raised)
        .border_b(1)
        .border_color(t.border)
        .children(
          repos.map((r) =>
            h_flex()
              .id(`bfp-graph-repo-opt-${r.rel}`)
              .h(24)
              .px(8)
              .gap(6)
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .when(r.root === state.repoRoot, (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => handlers.onSelectRepo(r.root, cx))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(r.rel))
              .when(Boolean(r.branch), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(r.branch))),
          ),
        )
    : null;

  const listBody = error
    ? div().p(8).text_size(11.5).text_color(t.ansi1 ?? t.dim).child(String(error))
    : !commits.length
      ? div().p(8).text_size(11.5).text_color(t.dim).child(loading ? "Loading graph…" : "No commits")
      : v_flex()
          .id("bfp-graph-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .px(4)
          .py(2)
          .children(
            commits.map((c) => {
              const selected = c.hash === selectedHash;
              const primaryRef = c.refs[0] ?? null;
              return h_flex()
                .id(`bfp-graph-commit-${c.shortHash}`)
                .h(ROW_H)
                .flex_none()
                .px(4)
                .gap(6)
                .items_center()
                .rounded(5)
                .cursor_pointer()
                .when(selected, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .tooltip(`${c.shortHash} · ${c.author} (${c.relTime})\n${c.subject}`)
                .on_click((_e, cx) => handlers.onSelectCommit(c, cx))
                .child(laneGraphic(c, visibleLanes, t))
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(11.5)
                    .text_color(selected ? t.foreground : t.muted)
                    .child(c.subject || c.shortHash),
                )
                .when(Boolean(primaryRef), (el) => el.child(refBadge(primaryRef, t, 68)));
            }),
          )
          .when(Boolean(hasMore), (el) =>
            el.child(
              div()
                .id("bfp-graph-load-more")
                .h(26)
                .mx(6)
                .my(4)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .border_1()
                .border_color(t.border)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => handlers.onLoadMore(cx))
                .child(loading ? "Loading…" : "Load more"),
            ),
          );

  const resizeHandle = open && handlers.onResizeStart
    ? div()
        .id("bfp-graph-resize-handle")
        .h(5)
        .flex_none()
        .w_full()
        .cursor_row_resize()
        .bg(resizing ? withAlpha(t.accent, "99") : t.transparent ?? "#00000000")
        .hover((s) => s.bg(withAlpha(t.accent, "66")))
        .tooltip("Drag to resize Graph panel")
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          handlers.onResizeStart(e, cx);
        })
    : null;

  return v_flex()
    .flex_none()
    .h(panelH)
    .min_h(120)
    .when(Boolean(resizeHandle), (el) => el.child(resizeHandle))
    .child(header)
    .when(Boolean(picker), (el) => el.child(picker))
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .child(listBody),
    );
}

export function commitDetailView(detail, t, handlers) {
  const { remoteUrl, onCopyHash, onOpenUrl, onOpenFile } = handlers;
  const ghUrl = githubCommitUrl(remoteUrl, detail.hash);
  const msgLines = String(detail.message ?? "").split(/\r?\n/);
  const title = msgLines[0] ?? "";
  const body = msgLines.slice(1).join("\n").trim();

  return v_flex()
    .id("bfp-commit-detail")
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .p(18)
    .gap(14)
    .child(
      v_flex()
        .gap(6)
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .flex_wrap()
            .child(div().text_size(12.5).font_semibold().text_color(t.accent).child(detail.author))
            .child(div().text_size(11.5).text_color(t.dim).child(`${detail.relTime} · ${detail.date}`)),
        )
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
        .when(Boolean(body), (el) =>
          el.child(
            div()
              .p(10)
              .rounded(6)
              .bg(t.raised)
              .border_1()
              .border_color(t.border)
              .text_size(12)
              .text_color(t.muted)
              .child(body),
          ),
        ),
    )
    .child(
      h_flex()
        .gap(10)
        .items_center()
        .flex_wrap()
        .child(div().text_size(12).text_color(t.muted).child(`${detail.files.length} file${detail.files.length === 1 ? "" : "s"} changed`))
        .when(detail.add > 0, (el) => el.child(div().text_size(12).text_color(t.ansi2).child(`+${detail.add}`)))
        .when(detail.del > 0, (el) => el.child(div().text_size(12).text_color(t.ansi1).child(`−${detail.del}`))),
    )
    .when(detail.refs.length > 0, (el) =>
      el.child(
        h_flex()
          .gap(6)
          .flex_wrap()
          .children(detail.refs.map((r) => refBadge(r, t, 180))),
      ),
    )
    .child(
      h_flex()
        .gap(10)
        .items_center()
        .child(
          h_flex()
            .id("bfp-commit-copy-hash")
            .h(24)
            .px(8)
            .gap(5)
            .items_center()
            .rounded(5)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .tooltip("Copy full commit hash")
            .on_click((_e, cx) => onCopyHash(detail.hash, cx))
            .child(div().text_size(11.5).text_color(t.foreground).child(detail.shortHash))
            .child(div().text_size(10.5).text_color(t.dim).child("Copy")),
        )
        .when(Boolean(ghUrl), (el) =>
          el.child(
            div()
              .id("bfp-commit-open-gh")
              .h(24)
              .px(8)
              .flex()
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(withAlpha(t.accent, "66"))
              .text_size(11.5)
              .text_color(t.accent)
              .cursor_pointer()
              .hover((s) => s.bg(withAlpha(t.accent, "1f")))
              .on_click((_e, cx) => onOpenUrl(ghUrl, cx))
              .child("Open on GitHub"),
          ),
        ),
    )
    .child(div().h(1).bg(t.border))
    .child(
      v_flex()
        .gap(2)
        .child(div().pb(4).text_size(11.5).font_semibold().text_color(t.muted).child("Changed files"))
        .children(
          detail.files.map((f) => {
            const slash = f.path.lastIndexOf("/");
            const name = slash >= 0 ? f.path.slice(slash + 1) : f.path;
            const dir = slash >= 0 ? f.path.slice(0, slash) : "";
            return h_flex()
              .id(`bfp-commit-file-${f.path}`)
              .h(28)
              .px(8)
              .gap(8)
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip(f.path)
              .on_click((_e, cx) => onOpenFile(f.path, cx))
              .child(div().text_size(12).text_color(t.foreground).child(name))
              .when(Boolean(dir), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir)))
              .when(!dir, (el) => el.child(div().flex_1()))
              .when(f.binary, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("binary")))
              .when(!f.binary && f.add > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
              .when(!f.binary && f.del > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
          }),
        ),
    );
}
