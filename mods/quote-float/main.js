import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { focused, props, run, theme } from "herdr";

export default class QuoteFloat extends View {
  render() {
    const f = focused();
    if (!f?.selection || !f?.terminal) return div().size(0);
    const t = theme();
    const cmd = props()?.command ?? "ide-agents.quote-selection";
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
          .tooltip("Quote selected text into terminal (⌘⌥Q)")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run(cmd);
          })
          .child(div().text_size(12).font_medium().text_color(t.foreground).child("Quote"))
          .child(div().text_size(10.5).text_color(t.dim).child("⌘⌥Q")),
      );
  }
}
