// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, window, terminals, spaces, panes, exec, notify, focused, terminalRows } from "herdr";

function toBase64(str) {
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
}

function readSelectionText(terminal, selection) {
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
}

async function readClipboard() {
  const plat = window()?.platform;
  const r = plat === "windows"
    ? await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Clipboard -Raw"])
    : plat === "linux"
      ? await exec("sh", ["-c", "xclip -o -selection clipboard 2>/dev/null || wl-paste"])
      : await exec("pbpaste", []);
  if (r.code !== 0) {
    return { text: "", error: String(r.stderr || r.stdout || `exit ${r.code}`).trim() };
  }
  return { text: r.stdout ?? "", error: null };
}

async function writeClipboard(text) {
  const plat = window()?.platform;
  const r = plat === "windows"
    ? await exec("powershell", ["-NoProfile", "-Command", `Set-Clipboard -Value ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${toBase64(String(text ?? ""))}')))`])
    : plat === "linux"
      ? await exec("sh", ["-c", 'printf %s "$1" | (xclip -selection clipboard 2>/dev/null || wl-copy)', "copy", text])
      : await exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", text]);
  return r.code === 0;
}

function formatBlockquote(raw) {
  const cleaned = String(raw ?? "")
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
  const out = [];
  let prevBlank = false;
  for (const line of cleaned) {
    if (!line) {
      if (!prevBlank) out.push("");
      prevBlank = true;
    } else {
      out.push(line);
      prevBlank = false;
    }
  }
  if (!out.length) return "";
  return out.map((line) => (line ? `> ${line}` : ">")).join("\n") + "\n\n";
}

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(term
          ? [
              ["Copy", "terminal.copy", {}],
              ["Paste", "terminal.paste", {}],
              ["Quote Selection", "quote-selection", {}],
            ]
          : []),
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

function menuIcon(command, args) {
  const name = command === "terminal.copy" ? "files" : (command === "terminal.paste" || command === "quote-selection") ? "file-text" : command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  if (name === "quote-selection") {
    const k = keys().find((b) => b.section === "terminal" && b.action === "ide-agents.quote-selection");
    return formatShortcut(k?.keys, window()?.platform === "macos");
  }
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => (b.section === "global" || b.section === "terminal") && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  quoteSelection(cx) {
    const overlayId = props()?.overlay;
    const targetPane = props()?.target?.pane;
    cx.spawn(async () => {
      try {
        if (targetPane && panes().some((p) => p.pane === targetPane)) run("pane.focus", { pane: targetPane });
        const f = focused();
        let raw = readSelectionText(f?.terminal, f?.selection);
        if (!raw) {
          run("terminal.copy");
          if (window()?.platform === "windows") await exec("powershell", ["-NoProfile", "-Command", "Start-Sleep -Milliseconds 120"]).catch(() => null);
          else await exec("sh", ["-c", "sleep 0.08"]).catch(() => null);
          const clip = await readClipboard();
          if (clip.error) {
            notify({ title: "Quote Selection failed", body: clip.error, level: "error" });
            return;
          }
          raw = clip.text;
        }
        const quoted = formatBlockquote(raw);
        if (!quoted) {
          notify({ title: "Quote Selection", body: "No text selected or clipboard is empty.", level: "warning", timeout: 1800 });
          return;
        }
        const ok = await writeClipboard(quoted);
        if (!ok) {
          notify({ title: "Quote Selection", body: "Could not write formatted quote to clipboard.", level: "error" });
          return;
        }
        if (targetPane && panes().some((p) => p.pane === targetPane)) run("pane.focus", { pane: targetPane });
        run("terminal.paste");
      } catch (e) {
        notify({ title: "Quote Selection failed", body: String(e?.message ?? e), level: "error" });
      } finally {
        if (overlayId) closeOverlay(overlayId);
      }
    });
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    if (it[1] === "quote-selection") {
      this.quoteSelection(cx);
      return;
    }
    closeOverlay(props()?.overlay);
    if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else if (it[1] === "terminal.copy" || it[1] === "terminal.paste") {
      const targetPane = props()?.target?.pane;
      if (targetPane && panes().some((p) => p.pane === targetPane)) run("pane.focus", { pane: targetPane });
      run(it[1]);
    } else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme") || (list[i - 1][1] === "quote-selection" && it[1] !== "quote-selection")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
