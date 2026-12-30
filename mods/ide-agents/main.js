import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, exec, focused, layout, nextCommand, notify, openOverlay, panes, playSound, props, run, setAgentOrder, setShared, shared, spaces, terminalRows, terminals, theme, window, checking } from "herdr";
import { GitTracker } from "./git.js";
import { MachineList } from "./machines.js";
import { ClaudeSessions } from "./claude.js";
import { UsageTracker } from "./usage.js";
import { AgentGit } from "./agent-git.js";
import { publishAgents } from "./publish.js";
import { ProviderQuota } from "./quota.js";
import { QuotaView } from "./quota-view.js";
import { Inbox } from "./inbox.js";
import { Accordion, accordionOn } from "./accordion.js";
import { compactRow, spaceRow } from "./rows.js";
import { entriesOf, tabTree, compactTabTree } from "./tree.js";
import { Registry, liveRecord } from "./registry.js";
import { LostAgents } from "./lost-view.js";
import { HealthCheck } from "./health.js";
import { HerdrMonitor, monitorLine } from "./monitor.js";
import { AgentMenu, isAgentMenu, openAgentMenu } from "./agent-menu.js";
import { KEY, assignColors, roleName, isOpen, narrow, place, setOpen, showShells, soundsOn, urgent, where } from "./util.js";

const TICK = 3000;
const AWAY_TICKS = 5;
const SETTLE_MS = 2000;
const AGENT_GIT_MS = 10000;
const AGENT_GIT_AWAY_TICKS = 6;

const awake = () => window()?.active !== false;

export default class SpacesAgents extends View {
  init(_props, cx) {
    if (isAgentMenu(props())) {
      this.agentMenu = new AgentMenu(props(), cx);
      return;
    }
    this.git = new GitTracker();
    this.machines = new MachineList();
    this.claude = new ClaudeSessions();
    this.usage = new UsageTracker();
    this.agentGit = new AgentGit();
    this.providers = new ProviderQuota();
    this.quotaView = new QuotaView();
    this.inbox = new Inbox();
    this.accordion = new Accordion();
    this.registry = new Registry();
    this.lost = new LostAgents(this.registry, this.machines, cx.focus_handle());

    this.health = new HealthCheck();

    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.drag = { pressed: null, over: null };
    this.tabDrag = { spaceId: null, fromTab: null, pinned: false, overTab: null, startY: 0, moved: false };
    this.unread = new Set();
    this.scroll = ScrollHandle.new();
    this.activeAt = -1;
    this.ticks = 0;
    this.monitor = new HerdrMonitor();
    if (checking()) return;
    this.registry.load(cx);
    this.health.start(cx);
    this.machines.refresh(cx);
    this.claude.refresh(panes(), true, cx);
    this.claude.watch(cx);
    this.usage.refresh(this.claude.sessionIds(), cx);
    this.usage.watch(() => this.claude.sessionIds(), cx);
    this.providers.refreshDue(cx);
    this.inbox.start(cx);
    this.monitor.start(cx);
    this.listen(cx);
    this.dirty = true;
    this.checkedAt = 0;
    cx.timer.every(30000, (cx) => { if (awake()) this.usage.refresh(this.claude.sessionIds(), cx); });
    cx.timer.every(15000, (cx) => { if (awake()) this.machines.refresh(cx); });
    this.agentGitTicks = 0;
    cx.timer.every(AGENT_GIT_MS, (cx) => {
      this.agentGitTicks += 1;
      if (awake() || this.agentGitTicks % AGENT_GIT_AWAY_TICKS === 1) this.refreshAgentGit(cx);
    });
    cx.timer.every(TICK, (cx) => { if (awake()) this.providers.refreshDue(cx); });
    cx.timer.every(250, (cx) => this.checkNew(cx));
    cx.timer.every(TICK, (cx) => this.tick(cx));
    cx.timer.every(30000, (cx) => { if (this.hasAgents && awake()) cx.notify(); });
  }

  listen(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "accordion" || command === "ide-agents.accordion") this.accordion.toggle(cx);
        else if (command === "reopen-tab" || command === "ide-agents.reopen-tab") this.reopenTab(cx);
        else if (command === "quote-selection" || command === "ide-agents.quote-selection") this.quoteSelection(cx);
        else if (command === "cycle-sidebar" || command === "ide-agents.cycle-sidebar") this.cycleSidebar();
        cx.notify();
      }
    });
  }

  findSidebar(node = layout()) {
    if (node?.id === "sidebar") return node;
    for (const c of node?.children ?? []) {
      const f = this.findSidebar(c);
      if (f) return f;
    }
    return null;
  }

  cycleSidebar() {
    const sb = this.findSidebar();
    if (!sb) return;
    if (sb.hidden) {
      const w = Number(shared("sidebar.width"));
      run("layout.resize", { id: "sidebar", px: w >= 160 ? w : 308 });
      run("layout.show", { id: "sidebar" });
    } else if ((sb.size?.px ?? 308) >= 160) {
      setShared("sidebar.width", sb.size?.px ?? 308);
      run("layout.resize", { id: "sidebar", px: 52 });
    } else {
      run("layout.hide", { id: "sidebar" });
    }
  }

  quoteSelection(cx) {
    const toBase64 = (str) => {
      const bytes = [];
      for (let i = 0; i < str.length; i += 1) {
        let cp = str.charCodeAt(i);
        if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
          const next = str.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
            i += 1;
          }
        }
        if (cp < 0x80) bytes.push(cp);
        else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      }
      const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      let out = "";
      for (let i = 0; i < bytes.length; i += 3) {
        const a = bytes[i];
        const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
        const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
        const n = (a << 16) | (b << 8) | c;
        out += chars[(n >> 18) & 63];
        out += chars[(n >> 12) & 63];
        out += i + 1 < bytes.length ? chars[(n >> 6) & 63] : "=";
        out += i + 2 < bytes.length ? chars[n & 63] : "=";
      }
      return out;
    };
    const readSelectionText = (terminal, selection) => {
      if (!terminal || !selection?.start || !selection?.end) return "";
      const a = selection.start;
      const b = selection.end;
      const forward = a.row < b.row || (a.row === b.row && a.col <= b.col);
      const start = forward ? a : b;
      const end = forward ? b : a;
      const chunks = [];
      let row = start.row;
      let line = "";
      while (row <= end.row) {
        const count = Math.min(128, end.row - row + 1);
        const res = terminalRows(terminal, row, count);
        if (!res?.rows?.length) break;
        for (let i = 0; i < res.rows.length; i += 1) {
          const curRow = row + i;
          const r = res.rows[i];
          let col = 0;
          let text = "";
          for (const cell of r.cells ?? []) {
            const width = cell.wide ? 2 : 1;
            const cellStart = col;
            const cellEnd = col + width - 1;
            col += width;
            if (curRow === start.row && cellEnd < start.col) continue;
            if (curRow === end.row && cellStart > end.col) continue;
            text += cell.text || " ";
          }
          line += text;
          if (!r.wrapped || curRow === end.row) {
            chunks.push(line.replace(/[ \t]+$/g, ""));
            line = "";
          }
        }
        row += res.rows.length;
      }
      if (line) chunks.push(line.replace(/[ \t]+$/g, ""));
      return chunks.join("\n");
    };
    cx.spawn(async () => {
      try {
        const plat = window()?.platform;
        const f = focused();
        let raw = readSelectionText(f?.terminal, f?.selection);
        if (!raw) {
          run("terminal.copy");
          if (plat === "windows") await exec("powershell", ["-NoProfile", "-Command", "Start-Sleep -Milliseconds 120"]).catch(() => null);
          else await exec("sh", ["-c", "sleep 0.08"]).catch(() => null);
          const r = plat === "windows"
            ? await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Clipboard -Raw"])
            : plat === "linux"
              ? await exec("sh", ["-c", "xclip -o -selection clipboard 2>/dev/null || wl-paste"])
              : await exec("pbpaste", []);
          if (r.code !== 0) {
            notify({ title: "Quote Selection failed", body: String(r.stderr || r.stdout || `exit ${r.code}`).trim(), level: "error" });
            return;
          }
          raw = String(r.stdout ?? "");
        }
        const cleaned = raw
          .replace(/\r\n?/g, "\n")
          .split("\n")
          .map((line) => {
            const hasBox = /[\u2500-\u257F\uFFFD]/.test(line);
            if (hasBox) {
              return line
                .replace(/[\u2500-\u257F\uFFFD]/g, (ch) => (ch === "│" || ch === "┃" || ch === "║" ? " | " : ""))
                .replace(/[ \t]*\|[ \t]*/g, " | ")
                .replace(/[ \t]{2,}/g, " ")
                .trim()
                .replace(/^\|+\s*|\s*\|+$/g, "")
                .trim();
            }
            const lead = (/^[ \t]*/.exec(line) ?? [""])[0];
            const body = line.slice(lead.length).trimEnd();
            if (!body) return "";
            const normalized = body.includes("|")
              ? body.replace(/[ \t]*\|[ \t]*/g, " | ").replace(/^[ \t]*\|[ \t]*|[ \t]*\|[ \t]*$/g, "")
              : body;
            return normalized.trim() ? `${lead}${normalized.trimEnd()}` : "";
          });
        while (cleaned.length && !cleaned[0]) cleaned.shift();
        while (cleaned.length && !cleaned[cleaned.length - 1]) cleaned.pop();
        const lines = [];
        let prevBlank = false;
        for (const line of cleaned) {
          if (!line) {
            if (!prevBlank) lines.push("");
            prevBlank = true;
          } else {
            lines.push(line);
            prevBlank = false;
          }
        }
        if (!lines.length) {
          notify({ title: "Quote Selection", body: "No text selected or clipboard is empty.", level: "warning", timeout: 1800 });
          return;
        }
        const quoted = lines.map((line) => (line ? `> ${line}` : ">")).join("\n") + "\n\n";
        const w = plat === "windows"
          ? await exec("powershell", ["-NoProfile", "-Command", `Set-Clipboard -Value ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${toBase64(quoted)}')))`])
          : plat === "linux"
            ? await exec("sh", ["-c", 'printf %s "$1" | (xclip -selection clipboard 2>/dev/null || wl-copy)', "copy", quoted])
            : await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", quoted]);
        if (w.code === 0) run("terminal.paste");
        else notify({ title: "Quote Selection failed", body: String(w.stderr || w.stdout || `exit ${w.code}`).trim(), level: "error" });
      } catch (e) {
        notify({ title: "Quote Selection failed", body: String(e?.message ?? e), level: "error" });
      }
    });
  }

  reopenTab(cx) {
    this.lost.reopen(this.registry.lost(new Set(this.claude.sessionIds())), cx);
  }

  tick(cx) {
    this.ticks += 1;
    if (!awake() && this.ticks % AWAY_TICKS !== 0) {
      this.announce();
      return;
    }
    this.claude.refresh(panes(), true, cx);
    const ids = this.claude.sessionIds();
    if (ids.join() !== this.usageIds) {
      this.usageIds = ids.join();
      this.usage.refresh(ids, cx);
    }
    this.announce();
    this.track(cx);
  }

  refreshAgentGit(cx) {
    this.agentGit.refresh(this.liveClaude().map(({ info }) => ({ sessionId: info.sessionId, cwd: info.cwd })), cx);
  }

  liveClaude() {
    return panes().filter((p) => p.terminal && !p.terminal.includes("/"))
      .map((p) => ({ p, info: this.claude.info(p.terminal) }))
      .filter(({ info }) => info?.sessionId);
  }

  track(cx) {
    const live = this.liveClaude();
    const now = Date.now();
    this.registry.record(live.map(({ p, info }) => liveRecord(p, info, now)), cx);
    if (awake()) this.registry.tick(cx);
  }

  checkNew(cx) {
    const now = Date.now();
    if (!this.dirty && now - this.checkedAt < SETTLE_MS) return;
    this.dirty = false;
    this.checkedAt = now;
    const sp = spaces();
    this.born = Object.fromEntries(sp.filter((s) => !this.shown.has(s.id)).map((s) => [s.id, this.born[s.id] ?? now]));
    const due = this.git.due(now, sp, panes(), this.machines.folded);
    if (due.size) this.git.refresh(due, cx);
    const waiting = sp.some((s) => !this.shown.has(s.id));
    this.dirty = waiting;
    if (waiting) cx.notify();
  }

  announce() {
    const done = this.claude.takeTransitions();
    if (!done.length) return;
    const native = new Set(agents().map((a) => a.address));
    const tabNow = focused()?.tab;
    const ps = panes();
    const paneNow = focused()?.pane;
    const unseen = done.filter((address) => !window().active || ps.find((p) => p.terminal === address)?.pane !== paneNow);
    if (unseen.length) this.unread = new Set([...this.unread, ...unseen]);
    const away = done.filter((address) => !native.has(address)).map((address) => ps.find((p) => p.terminal === address))
      .filter((p) => p && (p.tab !== tabNow || !window().active));
    if (!away.length) return;
    if (soundsOn()) playSound("done");
    away.forEach((p) => notify({
      title: `Claude · ${this.claude.info(p.terminal)?.name ?? p.terminal}`,
      body: "Finished its turn",
      level: "success",
      timeout: 5000,
      action: { name: "pane.focus", args: { pane: p.pane } },
    }));
  }

  menu(w) {
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  ordered(sp, ps) {
    const ready = (w) => this.shown.has(w.id) || this.git.known(where(w, ps)) || Date.now() - (this.born[w.id] ?? Date.now()) > 1500;
    this.shown = new Set(sp.filter(ready).map((w) => w.id));
    const list = sp.map((w, i) => ({ w, i, g: this.git.info(where(w, ps)) })).filter((r) => this.shown.has(r.w.id));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const firsts = list.filter((r) => r.g && !r.g.linked).filter((r, n, all) => all.findIndex((o) => o.g.repo === r.g.repo) === n);
    const heads = new Set(firsts.map((r) => r.w.id));
    return list.filter((r) => !nested(r)).flatMap((r) => {
      if (!heads.has(r.w.id)) return [{ ...r, tree: null }];
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      return [{ ...r, tree: null }, ...kids.map((k, n) => ({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }))];
    });
  }

  withTabs(rows, ps) {
    const native = new Map(agents().map((a) => [a.address, a]));
    return rows.map((r) => {
      const tabs = (r.w.tabs ?? []).map((tab) => ({ tab, entries: entriesOf(tab, ps, native, this.deps()) }));
      const summary = urgent(tabs.flatMap(({ entries }) => entries.filter((e) => e.kind === "agent").map((e) => e.status)));
      const dir = r.w.machine ? null : place(r.w, ps);
      return { ...r, tabs, summary, dir, dirty: this.agentGit.repo(dir), open: isOpen(r.w.id, true), toggle: () => setOpen(r.w.id, !isOpen(r.w.id, true)) };
    });
  }

  deps() {
    const ts = terminals();
    return { claude: this.claude, usage: this.usage, agentGit: this.agentGit, unread: this.unread, terminalName: (address) => roleName(address, ts) };
  }

  markSeen(ps) {
    if (!this.unread.size) return;
    const seen = window().active ? ps.find((p) => p.pane === focused()?.pane)?.terminal : null;
    const live = new Set(ps.map((p) => p.terminal));
    const kept = [...this.unread].filter((address) => address !== seen && live.has(address));
    if (kept.length !== this.unread.size) this.unread = new Set(kept);
  }

  draw(collapsed, ctx) {
    return (r) => {
      if (collapsed) return [compactRow(r, ctx.t), ...compactTabTree(r.w, r.tabs, ctx)];
      const head = spaceRow(r, ctx);
      return r.open ? [head, ...tabTree(r.w, r.tabs, { ...ctx, spaceTop: r.dirty?.top ?? null, tabDrag: this.tabDrag })] : [head];
    };
  }

  header(t, collapsed) {
    const shells = showShells();
    const problem = this.claude.error || this.claude.watchError || this.usage.error || this.agentGit.error || this.providers.error || this.machines.error || this.inbox.error || this.accordion.error || this.registry.error || this.health.error;
    return h_flex().h(31).pl(16).pr(10).gap(2).items_center().text_size(11.5).text_color(t.dim)
      .when(collapsed, (el) => el.pl(0).pr(0).justify_center())
      .when(!collapsed, (el) => el.child(div().flex_1().child("Spaces & Agents")))
      .when(!collapsed && Boolean(problem), (el) => el.child(div().id("sa-problem").px(5).text_color(t.blocked).tooltip(String(problem)).child("!")))
      .when(!collapsed, (el) => el.child(div().id("sa-shells").size(26).flex_none().flex().items_center().justify_center().rounded(6)
        .text_color(shells ? t.muted : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(shells ? "Hide plain shells" : "Show plain shells")
        .on_click(() => setShared(KEY.shells, !shells))
        .child(svg(`mods/workspace-chrome/${shells ? "terminal" : "square"}.svg`).size(14))))
      .when(!collapsed, (el) => el.child(this.accordionButton(t)))
      .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14)));
  }

  accordionButton(t) {
    const on = accordionOn();
    return div().id("sa-accordion").size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(on ? t.muted : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(on ? "Teammate accordion: on" : "Teammate accordion: off")
      .on_click((_e, cx) => this.accordion.toggle(cx))
      .child(svg("mods/workspace-chrome/layers.svg").size(14));
  }

  reveal(active, at) {
    this.activeAt = at;
    if (active === this.revealed && at === this.revealedAt) return;
    this.revealed = active;
    this.revealedAt = at;
    if (at >= 0) this.scroll.scroll_to_item(at);
  }

  render(cx) {
    if (this.agentMenu) return this.agentMenu.render(cx);
    this.dirty = true;
    const t = theme();
    this.accordion.watch(cx);
    const collapsed = narrow();
    const sp = spaces();
    const ps = panes();
    assignColors(sp);
    this.markSeen(ps);
    const rows = this.withTabs(this.ordered(sp, ps), ps);
    const order = rows.flatMap((r) => r.tabs.flatMap(({ entries }) => entries.filter((e) => e.kind === "agent").map((e) => e.terminal)));
    this.hasAgents = order.length > 0;
    publishAgents(rows.flatMap((r) => r.tabs.flatMap(({ entries }) => entries)));
    setAgentOrder(order);
    const ctx = { t, drag: this.drag, onMenu: (w) => this.menu(w), now: Date.now(), focusedPane: focused()?.pane, onAgentMenu: openAgentMenu };
    const { items: list, activeAt } = this.machines.grouped({ rows, draw: this.draw(collapsed, ctx), sp, shown: this.shown, t, collapsed });
    this.reveal(sp.find((p) => p.active)?.id, activeAt);
    const lost = collapsed ? [] : this.lost.section(this.registry.lost(new Set(this.claude.sessionIds())), t, ctx.now);
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(this.header(t, collapsed))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => { this.drag.pressed = null; cx.notify(); })
        .children([...list, ...lost]))
      .when(!collapsed, (el) => el.child(this.quotaView.render({ usage: this.usage, providers: this.providers }, t, ctx.now, monitorLine(this.monitor, t))));
  }
}
