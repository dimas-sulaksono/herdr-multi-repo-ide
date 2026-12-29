import { div } from "gpui-kit";
import { Input, h_flex, v_flex } from "gpui-base";
import { withAlpha } from "./table-pdf.js";

export function repoCommitBox(repo, state, t, handlers) {
  const { inputState, message, stagedCount, totalCount, busy, error, menuOpen } = state;
  const canCommit = !busy && stagedCount > 0 && Boolean(String(message ?? "").trim());
  const canStageAll = !busy && totalCount > 0 && stagedCount < totalCount;
  const canUnstageAll = !busy && stagedCount > 0;

  const menuItem = (id, label, enabled, onClick) =>
    h_flex()
      .id(id)
      .h(26)
      .px(8)
      .items_center()
      .rounded(4)
      .text_size(11.5)
      .text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick))
      .child(label);

  return v_flex()
    .id(`bfp-repo-commit-${repo.rel}`)
    .flex_none()
    .px(8)
    .pt(2)
    .pb(6)
    .gap(5)
    .child(
      div()
        .w_full()
        .on_key_down((e, cx) => {
          const k = String(e.key ?? "").toLowerCase();
          if (k === "enter" && (e.modifiers?.platform || !e.modifiers?.shift)) {
            cx.stop_propagation();
            handlers.onCommit(cx);
          }
        })
        .child(Input.new(inputState).h(26).text_size(12)),
    )
    .when(Boolean(error), (el) =>
      el.child(div().text_size(11).text_color(t.ansi1 ?? t.blocked).child(String(error))),
    )
    .child(
      h_flex()
        .w_full()
        .h(26)
        .rounded(5)
        .overflow_hidden()
        .border_1()
        .border_color(canCommit ? withAlpha(t.accent, "aa") : t.border)
        .child(
          h_flex()
            .id(`bfp-commit-btn-${repo.rel}`)
            .flex_1()
            .min_w(0)
            .h_full()
            .gap(5)
            .items_center()
            .justify_center()
            .bg(canCommit ? t.accent : t.raised)
            .text_size(12)
            .font_medium()
            .text_color(canCommit ? "#ffffff" : t.dim)
            .when(canCommit, (el) => el.cursor_pointer().hover((s) => s.opacity(0.9)).on_click((_e, cx) => handlers.onCommit(cx)))
            .tooltip(stagedCount > 0 ? `Commit ${stagedCount} staged file(s) on ${repo.branch}` : "Stage files first (use + or dropdown)")
            .child(busy ? "Committing…" : `✓ Commit${stagedCount > 0 ? ` (${stagedCount})` : ""}`),
        )
        .child(div().w(1).h_full().bg(canCommit ? withAlpha("#ffffff", "33") : t.border))
        .child(
          div()
            .id(`bfp-commit-menu-btn-${repo.rel}`)
            .w(24)
            .h_full()
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .bg(canCommit ? t.accent : t.raised)
            .text_size(10)
            .text_color(canCommit ? "#ffffff" : t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(canCommit ? withAlpha(t.accent, "cc") : t.hover))
            .tooltip("Stage / Unstage options")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              handlers.onToggleMenu(cx);
            })
            .child("⌄"),
        ),
    )
    .when(Boolean(menuOpen), (el) =>
      el.child(
        v_flex()
          .id(`bfp-commit-menu-${repo.rel}`)
          .p(3)
          .gap(1)
          .rounded(5)
          .bg(t.popover ?? t.raised)
          .border_1()
          .border_color(t.border)
          .child(menuItem(`bfp-stage-all-${repo.rel}`, `Stage All (${totalCount - stagedCount} unstaged)`, canStageAll, (_e, cx) => handlers.onStageAll(cx)))
          .child(menuItem(`bfp-unstage-all-${repo.rel}`, `Unstage All (${stagedCount} staged)`, canUnstageAll, (_e, cx) => handlers.onUnstageAll(cx))),
      ),
    );
}
