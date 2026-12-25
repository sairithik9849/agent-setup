// Modified from Herdr's built-in `workspace-status` mod (Apache-2.0; see /NOTICE). Changes by herdr-ranch: the machine shows only when it isn't this computer; no command palette hint; as wide as what it shows.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, settings } from "herdr";
import { TS } from "./ui.js";

export default class WorkspaceStatus extends View {
  // The layout can't size a block to its content, and spare width here would push the worktrees button away.
  fit(width) {
    const px = Math.ceil(width / (settings()?.zoom ?? 1)) + 14; // sizes arrive in window px; 14: the right padding
    if (px !== this.px) { this.px = px; run("layout.resize", { id: "status", px }); }
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().pr(14).items_center().justify_end().bg(t.chrome).text_size(TS.meta).text_color(t.muted).child(
      h_flex().id("status-content").flex_none().gap(16).items_center().on_size_change((size) => this.fit(size.width))
        .when(Boolean(space?.machine), el => el.child(label("server", space.machine)))
        .when(Boolean(space?.branch), el => el.child(label("branch", div().max_w(180).truncate().child(space.branch))))
        .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
          .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`)))),
    );
  }
}
