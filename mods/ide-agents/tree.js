import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, setShared, shared } from "herdr";
import { chevron, statusDot } from "./rows.js";
import { givenTabName, liveTitle, setOpen, shortName, showShells, urgent } from "./util.js";
import { agentRow, compactAgentRow } from "./agent-row.js";
import { pinnedSet } from "./agent-menu.js";

const TAB_ORDER_KEY = "ide-agents.tabOrder";

function getTabOrder(spaceId) {
  const all = shared(TAB_ORDER_KEY);
  const list = all && typeof all === "object" ? all[spaceId] : null;
  return Array.isArray(list) ? list : [];
}

function saveTabOrder(spaceId, orderedIds) {
  const all = shared(TAB_ORDER_KEY);
  const next = all && typeof all === "object" && !Array.isArray(all) ? { ...all } : {};
  next[spaceId] = orderedIds;
  setShared(TAB_ORDER_KEY, next);
}

function sortTabs(space, tabs, pinned) {
  const order = getTabOrder(space.id);
  const rank = (id) => {
    const idx = order.indexOf(id);
    return idx >= 0 ? idx : 1e9;
  };
  const pinnedTabs = [];
  const normalTabs = [];
  tabs.forEach((item, origIdx) => {
    (pinned.has(item.tab.id) ? pinnedTabs : normalTabs).push({ item, origIdx });
  });
  const byOrder = (a, b) => (rank(a.item.tab.id) - rank(b.item.tab.id)) || (a.origIdx - b.origIdx);
  pinnedTabs.sort(byOrder);
  normalTabs.sort(byOrder);
  return [...pinnedTabs, ...normalTabs].map((x) => x.item);
}

function withTabDrag(el, space, tabId, isPinned, ordered, ctx) {
  const drag = ctx.tabDrag;
  if (!drag) return el;
  const isSrc = drag.moved && drag.spaceId === space.id && drag.fromTab === tabId;
  const isOver = drag.moved && drag.spaceId === space.id && drag.overTab === tabId && drag.fromTab !== tabId && drag.pinned === isPinned;
  const fromIdx = isOver ? ordered.findIndex((x) => x.tab.id === drag.fromTab) : -1;
  const toIdx = isOver ? ordered.findIndex((x) => x.tab.id === tabId) : -1;
  const dropLine = isOver
    ? div().absolute().left(10).right(6).h(2).bg(ctx.t.accent).when(fromIdx < toIdx, (l) => l.bottom(0)).when(fromIdx > toIdx, (l) => l.top(0))
    : null;
  return el
    .relative()
    .when(isSrc, (e) => e.opacity(0.45))
    .when(Boolean(dropLine), (e) => e.child(dropLine))
    .on_mouse_down("left", (e) => {
      drag.spaceId = space.id;
      drag.fromTab = tabId;
      drag.pinned = isPinned;
      drag.overTab = null;
      drag.startY = e.position?.y ?? 0;
      drag.moved = false;
    })
    .on_mouse_move((e, cx) => {
      if (!drag.fromTab || drag.spaceId !== space.id) return;
      if (e.pressed_button !== "left") {
        drag.fromTab = null;
        drag.moved = false;
        drag.overTab = null;
        return;
      }
      if (!drag.moved && Math.abs((e.position?.y ?? 0) - drag.startY) >= 5) {
        drag.moved = true;
        cx.notify();
      }
      if (drag.moved && drag.pinned === isPinned && drag.fromTab !== tabId && drag.overTab !== tabId) {
        drag.overTab = tabId;
        cx.notify();
      }
    })
    .on_mouse_up("left", (_e, cx) => {
      const { fromTab, spaceId, moved, pinned: srcPinned } = drag;
      drag.spaceId = null;
      drag.fromTab = null;
      drag.overTab = null;
      drag.moved = false;
      if (!moved || !fromTab || spaceId !== space.id || fromTab === tabId || srcPinned !== isPinned) return;
      cx.stop_propagation();
      const ids = ordered.map((x) => x.tab.id);
      const from = ids.indexOf(fromTab);
      const to = ids.indexOf(tabId);
      if (from < 0 || to < 0) return;
      const [item] = ids.splice(from, 1);
      ids.splice(to, 0, item);
      saveTabOrder(space.id, ids);
      run("tab.move", { id: fromTab, index: to + 1 });
      cx.notify();
    });
}

function programOf(p, native, claude) {
  const own = native?.program ?? p.program ?? null;
  if (claude && own?.key !== "claude") return { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: false, agent: true };
  return own;
}

function staleReport(native, claude) {
  return Boolean(native && claude) && !/^claude/.test(native.app ?? native.program?.key ?? "");
}

function agentEntry(p, tab, native, claude, deps) {
  const program = programOf(p, native, claude);
  const title = program?.name ?? "Agent";
  const own = deps.terminalName(p.terminal);
  const fallback = claude ? claude.name : own || native.title || native.tab_name || "agent";
  const name = givenTabName(tab, program) || liveTitle(p.title, program, p.terminal) || fallback;
  const reported = native?.status ?? claude?.status ?? null;
  const status = reported === "idle" && deps.unread.has(p.terminal) ? "done" : reported;
  return { kind: "agent", program, pane: p.pane, tab: p.tab, terminal: p.terminal, label: shortName(name, tab.name), tip: `${title} · ${name}`, status, since: claude?.since ?? null, hint: claude?.waitingFor ?? null,
    sessionId: claude?.sessionId ?? null, cwd: claude?.cwd ?? null, ctx: deps.usage.context(claude?.sessionId), detail: deps.usage.detail(claude?.sessionId), git: deps.agentGit.get(claude?.sessionId, claude?.cwd), talk: deps.agentGit.talk(claude?.sessionId) };
}

export function entriesOf(tab, ps, native, deps) {
  return ps.filter((p) => p.tab === tab.id && p.terminal).map((p) => {
    const c = deps.claude.info(p.terminal);
    const reported = native.get(p.terminal);
    const n = staleReport(reported, c) ? null : reported;
    if (n || c) return agentEntry(p, tab, n, c, deps);
    const kind = p.program?.shell ? "shell" : "program";
    return { kind, program: p.program ?? null, pane: p.pane, tab: p.tab, terminal: p.terminal, label: p.program?.name || p.title || p.terminal, status: null, since: null, hint: null, ctx: null };
  });
}

export function visible(entries) {
  return showShells() ? entries : entries.filter((e) => e.kind !== "shell");
}

function icon(e, t) {
  const fallback = e.kind === "agent" ? "icons/agent.svg" : e.kind === "shell" ? "icons/shell.svg" : "icons/program.svg";
  const path = e.program?.icon || fallback;
  const tinted = e.program?.icon ? e.program.tint : true;
  return tinted ? svg(path).size(14).flex_none().text_color(e.kind === "agent" ? t.foreground : t.muted) : image(path).w(14).h(14).flex_none();
}

function terminalRow(e, ctx, space, isPinned, ordered) {
  const enriched = { ...e, pinned: isPinned };
  if (e.kind === "agent") return [withTabDrag(agentRow(enriched, ctx), space, e.tab, isPinned, ordered, ctx)];
  const { t, focusedPane } = ctx;
  const on = e.pane === focusedPane;
  const row = h_flex().id(`term-${e.pane}`).h(30).flex_none().mt(2).ml(10).pl(8).pr(10).gap(10).items_center().rounded(10).text_size(13)
    .when(on, (el) => el.bg(t.selected))
    .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
    .cursor_pointer()
    .on_click(() => run("pane.focus", { pane: e.pane }))
    .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); ctx.onAgentMenu(enriched); })
    .tooltip(e.tip ?? e.label)
    .child(h_flex().w(26).flex_none().justify_center().child(icon(e, t)))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(e.label))
    .when(isPinned, (el) => el.child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.accent)));
  return [withTabDrag(row, space, e.tab, isPinned, ordered, ctx)];
}

function tabSummary(entries, t) {
  const agents = entries.filter((e) => e.kind === "agent");
  const top = urgent(agents.map((e) => e.status));
  return h_flex().flex_none().gap(5).items_center()
    .when(agents.length > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(agents.length))))
    .when(Boolean(top), (el) => el.child(statusDot(top, t)));
}

function tabRow(space, tab, shown, open, isPinned, ordered, ctx) {
  const { t } = ctx;
  const label = /^\d+$/.test(tab.name) ? `Tab ${tab.name}` : tab.name;
  const row = h_flex().id(`tab-${tab.id}`).h(24).flex_none().pl(22).pr(8).gap(4).items_center().rounded(7).text_size(12)
    .hover((s) => s.bg(t.hover))
    .cursor_pointer()
    .on_click(() => {
      if (!space.active) run("space.select", { id: space.id });
      run("tab.select", { id: tab.id });
    })
    .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); ctx.onAgentMenu({ tab: tab.id, label, sessionId: null }); })
    .child(shown.length ? chevron(`tab-fold-${tab.id}`, open, t, () => setOpen(tab.id, !open)) : div().w(17).flex_none())
    .child(div().flex_1().min_w(0).truncate().text_color(space.active && tab.active ? t.foreground : t.muted).child(label))
    .when(isPinned, (el) => el.child(svg("mods/workspace-chrome/pin.svg").size(10).flex_none().text_color(t.accent)))
    .when(!open, (el) => el.child(tabSummary(shown, t)));
  return withTabDrag(row, space, tab.id, isPinned, ordered, ctx);
}

export function compactTabTree(space, tabs, ctx) {
  const pinned = pinnedSet();
  const ordered = sortTabs(space, tabs, pinned);
  return ordered.flatMap(({ tab, entries }) => {
    const isPinned = pinned.has(tab.id);
    const shown = visible(entries);
    return shown.map((e) => compactAgentRow({ ...e, pinned: isPinned }, ctx));
  });
}

export function tabTree(space, tabs, ctx) {
  const pinned = pinnedSet();
  const ordered = sortTabs(space, tabs, pinned);
  return ordered.flatMap(({ tab, entries }) => {
    const isPinned = pinned.has(tab.id);
    const shown = visible(entries);
    if (!shown.length) return [tabRow(space, tab, shown, true, isPinned, ordered, ctx)];
    return shown.flatMap((e) => terminalRow(e, ctx, space, isPinned, ordered));
  });
}
