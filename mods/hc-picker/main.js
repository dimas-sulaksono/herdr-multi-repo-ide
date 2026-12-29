import { View, div } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, focused, notify, props, run, terminals, theme, window } from "herdr";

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

async function writeClipboard(text) {
  const plat = window()?.platform;
  if (plat === "windows") {
    const b64 = toBase64(String(text ?? ""));
    return exec("powershell", [
      "-NoProfile",
      "-Command",
      `Set-Clipboard -Value ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')))`,
    ]);
  }
  if (plat === "linux") {
    return exec("sh", ["-c", 'printf %s "$1" | (xclip -selection clipboard 2>/dev/null || wl-copy)', "copy", text]);
  }
  return exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", text]);
}

function statusColor(status, t) {
  if (status === "working") return t.working ?? t.accent;
  if (status === "blocked") return t.blocked ?? t.ansi1;
  if (status === "done") return t.done ?? t.ansi2;
  return t.dim;
}

function fallbackList() {
  return terminals().map((term) => ({
    address: term.address,
    agent: term.program?.name || term.name || "terminal",
    status: term.status || "",
    where: term.where || term.cwd || "",
    cwd: term.cwd || "",
  }));
}

export default class HcPicker extends View {
  init(_props, cx) {
    this.input = InputState.new({ placeholder: "Search terminal ID, agent, tab, folder…" });
    this.items = [];
    this.selected = 0;
    this.loading = true;
    this.targetPane = focused()?.pane ?? null;
    this.input.focus?.();
    if (!checking()) this.load(cx);
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const res = await exec("hc", ["ls", "--json"], { timeout: 6000 }).catch(() => null);
        if (res?.code === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          if (Array.isArray(parsed?.terminals)) {
            this.items = parsed.terminals.map((t) => ({
              address: String(t.address ?? ""),
              agent: String(t.agent ?? "terminal"),
              status: String(t.status ?? ""),
              where: String(t.where ?? ""),
              cwd: String(t.cwd ?? ""),
            }));
          } else {
            this.items = fallbackList();
          }
        } else {
          this.items = fallbackList();
        }
      } catch {
        this.items = fallbackList();
      } finally {
        this.loading = false;
        this.selected = 0;
        cx.notify();
      }
    });
  }

  filtered() {
    const q = String(this.input?.value?.() ?? "").trim().toLowerCase();
    if (!q) return this.items;
    return this.items.filter((it) =>
      `${it.address} ${it.agent} ${it.where} ${it.cwd}`.toLowerCase().includes(q),
    );
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  pick(item, cx) {
    if (!item?.address) return;
    const label = item.where ? `${item.address} (${item.where})` : item.address;
    const text = `terminal ${label} `;
    const id = props()?.overlay;
    cx.spawn(async () => {
      try {
        const r = await writeClipboard(text);
        if (r?.code === 0) {
          if (this.targetPane) run("pane.focus", { pane: this.targetPane });
          run("terminal.paste");
        } else {
          notify({ title: "Insert failed", body: String(r?.stderr || `exit ${r?.code}`).trim(), level: "error" });
        }
      } catch (e) {
        notify({ title: "Insert failed", body: String(e?.message ?? e), level: "error" });
      } finally {
        if (id) closeOverlay(id);
      }
    });
  }

  render() {
    const t = theme();
    const list = this.filtered();
    if (this.selected >= list.length) this.selected = Math.max(0, list.length - 1);

    return v_flex()
      .id("hc-picker-modal")
      .size_full()
      .p(10)
      .gap(8)
      .bg(t.popover ?? t.raised)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        const k = String(e.key ?? "").toLowerCase();
        if (k === "escape") {
          cx.stop_propagation();
          this.close();
        } else if (k === "down") {
          cx.stop_propagation();
          if (list.length) this.selected = (this.selected + 1) % list.length;
          cx.notify();
        } else if (k === "up") {
          cx.stop_propagation();
          if (list.length) this.selected = (this.selected - 1 + list.length) % list.length;
          cx.notify();
        } else if (k === "enter" || k === "return") {
          cx.stop_propagation();
          const chosen = list[this.selected];
          if (chosen) this.pick(chosen, cx);
        }
      })
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Insert Terminal (hc ls)"))
          .child(div().flex_1())
          .child(div().text_size(10.5).text_color(t.dim).child("Enter: paste · Esc: close")),
      )
      .child(Input.new(this.input).h(32).text_size(13))
      .child(
        v_flex()
          .id("hc-picker-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(2)
          .when(this.loading && !list.length, (el) =>
            el.child(div().p(10).text_size(12).text_color(t.dim).child("Loading terminals…")),
          )
          .when(!this.loading && !list.length, (el) =>
            el.child(div().p(10).text_size(12).text_color(t.dim).child("No matching terminals.")),
          )
          .children(
            list.map((it, idx) => {
              const active = idx === this.selected;
              return h_flex()
                .id(`hc-pick-${it.address}`)
                .h(34)
                .flex_none()
                .px(10)
                .gap(8)
                .items_center()
                .rounded(7)
                .cursor_pointer()
                .when(active, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.pick(it, cx))
                .child(div().size(7).flex_none().rounded_full().bg(statusColor(it.status, t)))
                .child(div().flex_none().font_semibold().text_size(12.5).text_color(t.accent).child(it.address))
                .child(div().flex_none().text_size(11.5).text_color(t.muted).child(it.agent))
                .child(div().flex_1().min_w(0).truncate().text_right().text_size(11.5).text_color(t.dim).child(it.where || it.cwd));
            }),
          ),
      );
  }
}
