import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, hc, notify, openOverlay, run, setShared, shared, theme } from "herdr";

const GIT_WINDOW = { mod: "change-radar", kind: "window", key: "change-radar-panel", width: 0.6, height: 0.85 };
const SID = /^[\w-]+$/;
export const PINNED_KEY = "ide-agents.pinnedTabs";

export function pinnedSet() {
  const list = shared(PINNED_KEY);
  return new Set(Array.isArray(list) ? list : []);
}

export function isTabPinned(tabId) {
  return Boolean(tabId) && pinnedSet().has(tabId);
}

export function togglePinTab(tabId) {
  if (!tabId) return;
  const set = pinnedSet();
  if (set.has(tabId)) set.delete(tabId);
  else set.add(tabId);
  setShared(PINNED_KEY, [...set]);
}

const message = (e) => String(e?.message ?? e);

export const isAgentMenu = (p) => Boolean(p?.agentMenu);

export function openAgentMenu(entry) {
  const hasSession = SID.test(entry.sessionId ?? "");
  const hasTerm = Boolean(entry.terminal);
  const items = (entry.tab ? 3 : 0) + (hasTerm ? 1 : 0) + (hasSession ? 1 : 0);
  if (!items) return;
  openOverlay({
    mod: "ide-agents",
    kind: "popup",
    width: 220,
    height: items * 31 + 10,
    props: {
      agentMenu: true,
      sessionId: hasSession ? entry.sessionId : null,
      tab: entry.tab ?? null,
      terminal: entry.terminal ?? null,
      programKey: entry.program?.key ?? null,
      label: entry.label,
    },
  });
}

export async function windowOpen(mod) {
  const status = await exec("herdr-app", ["status"]);
  if (status.code !== 0) throw new Error((status.stderr || status.stdout).trim() || `herdr-app status exited ${status.code}`);
  return (JSON.parse(status.stdout).overlays ?? []).includes(mod);
}

export class AgentMenu {
  constructor(p, cx) {
    this.p = p;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() {
    closeOverlay(this.p.overlay);
  }

  sessionChanges(cx) {
    const id = this.p.sessionId;
    if (!id) return;
    cx.spawn(async () => {
      let open = false;
      try {
        open = await windowOpen("change-radar");
      } catch (e) {
        notify({ title: "Session changes", body: `Could not read herdr-app status, opening a new Git window: ${message(e)}`, level: "warning" });
      }
      this.close();
      if (open) run(`change-radar.session-${id}`);
      else openOverlay({ ...GIT_WINDOW, props: { tab: "session", sessionId: id } });
    });
  }

  pinTab() {
    const id = this.p.tab;
    this.close();
    if (id) togglePinTab(id);
  }

  renameTab() {
    const id = this.p.tab;
    this.close();
    if (id) run("tab.rename", { id });
  }

  cliFor(key, agentName) {
    const raw = String(key || agentName || "").toLowerCase();
    if (raw.includes("opencode")) return "opencode";
    if (raw.includes("claude")) return "claude";
    if (raw.includes("codex")) return "codex";
    if (raw.includes("antigravity") || raw.includes("agy")) return "agy";
    return "agy";
  }

  restartTab(cx) {
    const term = this.p.terminal;
    if (!term) {
      this.close();
      return;
    }
    cx.spawn(async () => {
      try {
        let agentName = this.p.programKey;
        if (!agentName) {
          const info = await hc(["get", term, "--json"]).catch(() => null);
          if (info?.code === 0) {
            try { agentName = JSON.parse(info.stdout)?.agent ?? null; } catch {}
          }
        }
        const cli = this.cliFor(this.p.programKey, agentName);
        await hc(["interrupt", term]).catch(() => null);
        await hc(["keys", term, "ctrl+c"]).catch(() => null);
        await exec("sh", ["-c", "sleep 0.6"]).catch(() => null);
        await hc(["send", term, cli]);
        notify({ title: "Restarted tab", body: `${this.p.label || term} → ${cli}`, level: "success", timeout: 2000 });
      } catch (e) {
        notify({ title: "Restart failed", body: message(e), level: "error" });
      } finally {
        this.close();
      }
    });
  }

  closeTab() {
    const id = this.p.tab;
    this.close();
    if (id) run("tab.close", { id });
  }

  render() {
    const t = theme();
    const pinned = isTabPinned(this.p.tab);
    const row = (id, label, tail, action, danger = false) =>
      h_flex().id(id).h(31).px(8).gap(9).rounded(7).items_center().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(action)
        .child(div().flex_1().text_color(danger ? (t.ansi1 ?? t.blocked) : t.foreground).child(label))
        .when(Boolean(tail), (el) => el.child(div().max_w(90).truncate().text_size(11).text_color(t.dim).child(tail)));
    return v_flex().id("agent-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter" && this.p.sessionId) this.sessionChanges(cx);
        else return;
        cx.stop_propagation();
      })
      .when(Boolean(this.p.sessionId), (el) => el.child(row("am-session-changes", "Session changes", this.p.label ?? "", (_e, cx) => this.sessionChanges(cx))))
      .when(Boolean(this.p.tab), (el) => el.child(row("am-pin-tab", pinned ? "Unpin Tab" : "Pin Tab", "", () => this.pinTab())))
      .when(Boolean(this.p.tab), (el) => el.child(row("am-rename-tab", "Rename tab", "", () => this.renameTab())))
      .when(Boolean(this.p.terminal), (el) => el.child(row("am-restart-tab", "Restart Tab", "", (_e, cx) => this.restartTab(cx))))
      .when(Boolean(this.p.tab), (el) => el.child(row("am-close-tab", "Close tab", "", () => this.closeTab(), true)));
  }
}
