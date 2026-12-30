import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { focused, keys, props, run, theme, window } from "herdr";

function formatShortcut(raw, mac) {
  if (!raw) return "";
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "Shift", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

  return raw.split(/\p{White_Space}+/u).filter(Boolean).map((stroke) => {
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
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find((mod) => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter((mod) => held.has(mod)).map((mod) => labels[mod]), label].join(mac ? "" : "+");
  }).join(", ");
}

function quoteShortcut(cmd) {
  const k = keys().find((b) => (b.section === "terminal" || b.section === "global") && b.action === cmd);
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

export default class QuoteFloat extends View {
  render() {
    const f = focused();
    if (!f?.selection || !f?.terminal) return div().size(0);
    const t = theme();
    const cmd = props()?.command ?? "ide-agents.quote-selection";
    const shortcut = quoteShortcut(cmd);
    const tip = shortcut
      ? `Quote selected text into terminal (${shortcut})`
      : "Quote selected text into terminal";
    return div()
      .p(6)
      .child(
        h_flex()
          .id("quote-float-pill")
          .h(28)
          .px(10)
          .gap(6)
          .items_center()
          .rounded(8)
          .bg(t.popover ?? t.raised)
          .border_1()
          .border_color(t.border)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(tip)
          .on_mouse_down("left", (_e, cx) => {
            cx.stop_propagation();
          })
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run(cmd);
          })
          .child(div().text_size(12).font_medium().text_color(t.foreground).child("Quote"))
          .when(Boolean(shortcut), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(shortcut))),
      );
  }
}
