// Orca-style account usage line: "Used  [Claude] 77%  [Codex] 47%", each provider's main limit, as one button.
// Numbers come from ./usage.py (each provider's usage endpoint, cached 5 min; Codex falls back to local rollout files).
// A click opens the usage panel above it (the same mod with props.panel): the providers, the way into the Accounts dialog
// and, when the agent-usage mod is installed, into its dashboard (forecasts, projects, history). Hovering a provider opens its details beside the list: every limit, every login's own numbers, a click
// to switch login (the Accounts dialog does the switching).
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, appHome, readTextFile, theme, shared, setShared, settings, props, run, openOverlay, closeOverlay } from "herdr";
import { TS, C, icon } from "./ui.js";

const left = (resetsAt, now) => {
  if (!resetsAt) return "";
  const s = Math.max(0, resetsAt - now);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};

const CLICK = "Click for details and other logins.";
const PROVIDERS = [
  { id: "claude", name: "Claude", icon: "icons/claude.svg", hint: "not available" },
  { id: "codex", name: "Codex", icon: "icons/codex.svg", hint: "run Codex to refresh" },
];
// The panel: two cards side by side on a see-through popup, standing on the bar. EDGE leaves room for their shadow.
const LIST = 300, DETAIL = 380, EDGE = 8, TALL = 460;
const windowName = (w) => (w.name === "7d" ? "Weekly" : w.name);
const planName = (p) => (p ? p[0].toUpperCase() + p.slice(1) : null);
// Cards fade in while sliding SHIFT px into place (no more than EDGE, or the popup's edge cuts them off).
const SHIFT = 8, MOVE = { duration: 180, easing: "ease-out" };
// The press that closes the panel also lands on the bar: that click then means "close", not "open again".
let closedAt = 0;
// Either the login or its numbers changed in another copy of a mod.
const changed = () => `${shared("accounts.changed") ?? 0}/${shared("usage.changed") ?? 0}`;

export default class UsageBar extends View {
  init(_props, cx) {
    this.panel = Boolean(props()?.panel); // false: this copy is the bar
    this.up = false;   // the panel has had its first layout: transitions only run on a change, so it starts out hidden
    this.pick = null;  // the provider whose details are open
    this.going = null; // the one fading out, drawn until it's gone
    this.at = null;    // what the pointer is on: "row:claude", "card:claude"
    this.data = props()?.data ?? null;   // the panel starts with the bar's numbers and reads the other logins
    this.load(cx, false);
    cx.timer.every(60000, (cx) => this.load(cx, false));
    if (this.panel) { this.findDashboard(cx); return; }
    // The Accounts dialog switched account, or the panel fetched: show those numbers now (a compare every 2 s, no redraw).
    this.seen = changed();
    cx.timer.every(2000, (cx) => { const n = changed(); if (n !== this.seen) { this.seen = n; this.load(cx, false); } });
  }

  load(cx, force) {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    if (force) cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", [appHome() + "/mods/usage-bar/usage.py", ...(force ? ["--force"] : []), ...(this.panel ? ["--all"] : [])], { timeout: 60000 });
        if (r.code === 0) this.data = JSON.parse(r.stdout);
        if (this.panel) setShared("usage.changed", Date.now());
      } catch {}
      this.busy = false;
      cx.notify();
      if (this.again) { this.again = false; this.load(cx, false); }
    });
  }

  // agent-usage is someone else's mod and may not be here: its row only shows when it can open.
  findDashboard(cx) {
    cx.spawn(async (cx) => {
      this.dashboard = await readTextFile(appHome() + "/mods/agent-usage/mod.json").then(Boolean, () => false);
      cx.notify();
    });
  }

  bar(t, pct, color, w) {
    return div().w(w).h(5).rounded(3).bg(t.border).flex_none()
      .child(div().h(5).rounded(3).bg(color).w(Math.max(1, Math.round((w * Math.min(pct, 100)) / 100))));
  }

  color(t, pct) {
    return pct >= 90 ? C(t).status.blocked : pct >= 70 ? C(t).status.working : t.accent;
  }

  // One provider in the button: icon and the main limit's percent. The rest is in the tooltip and the panel. Old numbers
  // are dimmed; red means nearly out.
  provider(t, { icon: ic }, info) {
    const main = info?.windows?.[0], dim = !main || info.stale;
    return h_flex().gap(6).items_center().flex_none()
      .child(image(ic).size(13))
      .child(h_flex().items_baseline().text_size(TS.body).text_color(dim ? t.dim : main.percent >= 90 ? C(t).status.blocked : t.foreground)
        .child(main ? String(Math.round(main.percent)) : "–")
        .when(Boolean(main), (e) => e.child(div().text_size(TS.tiny).child("%"))));
  }

  // A provider's part of the button's tooltip: each window, when it resets, which login, why it's stale.
  tip({ name, hint }, info, now) {
    const ws = info?.windows ?? [], main = ws[0];
    return [info?.account ? `${name} · account ${info.account}` : name,
      ...ws.map((w) => `${windowName(w)}: ${Math.round(w.percent)}% used${w.resets_at ? `, resets in ${left(w.resets_at, now)}` : ""}`),
      !main ? `No usage numbers yet: ${info?.error === "keychain" ? "can't read this login" : hint}.` : info.stale ? `Old numbers: ${hint}.` : null,
      info?.error ? `Last refresh failed (${info.error})${main ? "; showing the last good numbers" : ""}.` : null].filter(Boolean).join("\n");
  }

  async close() { if (this.panel) closedAt = Date.now(); }

  open() {
    if (Date.now() - closedAt < 400) return;
    const b = this.box, z = settings().zoom ?? 1; // the bar's place in the window, in window px
    openOverlay({ mod: "usage-bar", kind: "popup", frame: "none", width: LIST + DETAIL + 6 + 2 * EDGE, height: TALL,
      ...(b ? { at: { x: b.x, y: b.y - TALL * z } } : {}), props: { panel: true, data: this.data } });
  }

  // ---------- the panel ----------
  // The switch itself belongs to the Accounts dialog: it knows about running agents and asks before moving them.
  accounts(use = null) {
    closeOverlay(props().overlay);
    openOverlay({ mod: "accounts", kind: "dialog", width: 640, height: 560, props: use ? { use } : {} });
  }

  openDashboard() {
    closeOverlay(props().overlay);
    run("mod.open", { name: "agent-usage" });
  }

  // Details are open while the pointer is on the provider's row or on the details themselves.
  hover(part, id, inside, cx) {
    const spot = `${part}:${id}`;
    if (inside) this.at = spot; else if (this.at === spot) this.at = null; else return;
    // Leaving waits, so the pointer can cross the gap; so does switching, as it may cross the other row on the way there.
    const at = this.at, wait = !inside ? 250 : this.pick && this.pick !== id ? 120 : 0;
    if (!wait) return this.show(id, cx);
    cx.timer.after(wait, (cx) => { if (this.at === at) this.show(inside ? id : null, cx); });
  }

  show(id, cx) {
    if (this.pick === id) return;
    const old = this.pick;
    if (old) {
      this.going = old;
      cx.timer.after(MOVE.duration + 20, (cx) => { if (this.going === old) { this.going = null; cx.notify(); } });
    }
    this.pick = id;
    cx.notify();
  }

  refresh(t, id) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh now").on_click((_e, cx) => this.load(cx, true))
      .child(this.busy ? icon("loader-circle", 13).spin(900) : icon("refresh-cw", 13));
  }

  listRow(t, p, now) {
    const info = this.data?.[p.id], main = info?.windows?.[0], on = this.pick === p.id;
    return h_flex().id(`pl-${p.id}`).h(40).px(14).gap(8).items_center().cursor_pointer().when(on, (e) => e.bg(t.selected)).when(!on, (e) => e.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.show(p.id, cx))
      .on_hover((inside, cx) => this.hover("row", p.id, inside, cx))
      .child(image(p.icon).size(16).flex_none())
      .child(div().flex_none().text_size(TS.item).font_medium().text_color(t.foreground).child(p.name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(info?.plan ? `· ${planName(info.plan)}` : ""))
      .when(!main, (e) => e.child(div().flex_none().text_size(TS.small).text_color(t.dim).child(p.hint)))
      .when(Boolean(main), (e) => e
        .child(div().flex_none().text_size(TS.small).text_color(t.muted).child(left(main.resets_at, now)))
        .child(this.bar(t, main.percent, info.stale ? t.dim : this.color(t, main.percent), 30))
        .child(h_flex().w(34).flex_none().justify_end().text_size(TS.item).text_color(info.stale ? t.dim : t.foreground).child(`${Math.round(main.percent)}%`)))
      .child(icon("chevron-right", 13, t.dim));
  }

  windowRow(t, info, w, now) {
    return v_flex().gap(6)
      .child(h_flex().items_center()
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(windowName(w)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.resets_at ? `\u00a0· resets in ${left(w.resets_at, now)}` : ""))
        .child(div().flex_none().font_semibold().text_color(info.stale ? t.dim : t.foreground).child(`${Math.round(w.percent)}%`)))
      .child(this.bar(t, w.percent, info.stale ? t.dim : this.color(t, w.percent), DETAIL - 52)); // the card's inside: 2x12 around it, 2x12 in it, borders
  }

  accountRow(t, p, a, now) {
    const main = a.usage?.windows?.[0], dim = a.usage?.stale;
    return h_flex().id(`pa-${a.id}`).min_h(44).px(8).py(6).gap(8).items_center().rounded(7)
      .when(a.active, (e) => e.bg(t.selected))
      .when(!a.active, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.accounts(a.signedIn ? { provider: p.id, id: a.id } : null))
        .tooltip(a.signedIn ? `Start new ${p.name} agents on this login` : "Not signed in yet: open Accounts to finish"))
      .child(div().w(14).flex_none().when(a.active, (e) => e.child(icon("check", 13, t.muted))))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(TS.item).text_color(t.foreground).child(a.name))
        .when(Boolean(a.email) && a.email !== a.name, (e) => e.child(div().truncate().text_size(TS.small).text_color(t.dim).child(a.email))))
      .when(!main, (e) => e.child(div().flex_none().text_size(TS.small).text_color(t.dim).child(a.signedIn ? "Usage unavailable" : "Not signed in")))
      .when(Boolean(main), (e) => e.child(v_flex().flex_none().items_end().gap(1)
        .child(h_flex().gap(8).items_center()
          .child(this.bar(t, main.percent, dim ? t.dim : this.color(t, main.percent), 30))
          .child(h_flex().w(34).justify_end().text_size(TS.item).text_color(dim ? t.dim : t.foreground).child(`${Math.round(main.percent)}%`)))
        .child(div().text_size(TS.small).text_color(t.dim).child(dim ? "old numbers" : main.resets_at ? `resets in ${left(main.resets_at, now)}` : `${windowName(main)} not started`))));
  }

  card(t, id, w) {
    return v_flex().id(id).w(w).flex_none().rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation());
  }

  action(t, id, label, go) {
    return h_flex().id(id).h(38).px(14).items_center().cursor_pointer().text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click(go)
      .child(div().flex_1().child(label)).child(icon("chevron-right", 13, t.dim));
  }

  head(el) { return h_flex().h(42).flex_none().pl(14).pr(10).gap(8).items_center().children(el); }

  // One provider's details. The frame is always there, so opening is a change the transitions can run on; what's in it
  // is only drawn while it shows.
  detail(t, p, now) {
    const on = this.pick === p.id;
    return div().id(`up-slide-${p.id}`).absolute().bottom(0).left(on ? 0 : -SHIFT).opacity(on ? 1 : 0).transition("left", MOVE).transition("opacity", MOVE)
      .when(on || this.going === p.id, (e) => e.child(this.detailCard(t, p, now)));
  }

  detailCard(t, p, now) {
    const info = this.data?.[p.id], ws = info?.windows ?? [];
    const logins = this.data?.all?.[p.id], mins = Math.floor((now - (info?.fetched_at ?? now)) / 60);
    const trouble = info?.error ? `Last refresh failed (${info.error})${ws.length ? "; showing the last good numbers." : "."}` : info?.stale && ws.length ? `Old numbers: ${p.hint}.` : null;
    return this.card(t, `up-detail-${p.id}`, DETAIL).on_hover((inside, cx) => this.hover("card", p.id, inside, cx))
      .child(this.head([image(p.icon).size(16).flex_none(), div().flex_1().text_size(TS.item).font_semibold().text_color(t.foreground).child(p.name),
        div().flex_none().text_size(TS.small).child(info?.fetched_at ? `Updated ${mins ? `${left(now + mins * 60, now)} ago` : "just now"}` : "")]))
      .child(v_flex().mx(12).p(12).gap(12).rounded(8).border_1().border_color(t.border)
        .child(div().truncate().text_size(TS.item).font_semibold().text_color(t.foreground).child(info?.account ?? "System default"))
        .children(ws.map((w) => this.windowRow(t, info, w, now)))
        .when(!ws.length, (e) => e.child(div().child(`No usage numbers yet: ${p.hint}.`)))
        .when(Boolean(trouble), (e) => e.child(div().text_size(TS.small).text_color(t.dim).child(trouble))))
      .child(h_flex().h(30).mt(6).px(14).items_center().text_size(TS.small).font_semibold().child(div().flex_1().child("Accounts")).child("Used"))
      .child(v_flex().id(`up-logins-${p.id}`).px(6).pb(6).gap(1).max_h(190).overflow_y_scrollbar()
        .when(!logins, (e) => e.child(div().px(8).py(6).text_color(t.dim).child(this.busy ? "Reading accounts…" : "Could not read the accounts.")))
        .children((logins ?? []).map((a) => this.accountRow(t, p, a, now))));
  }

  panelView(t) {
    const now = Date.now() / 1000;
    // A fixed height (a popup shrinks to its content) keeps the cards standing on the bar; the see-through part counts as outside.
    return h_flex().id("usage-panel").w_full().h(TALL).p(EDGE).gap(6).items_end().text_size(TS.body).text_color(t.muted)
      .on_size_change((_size, cx) => { if (!this.up) { this.up = true; cx.notify(); } })
      .on_mouse_down("left", () => closeOverlay(props().overlay))
      .child(this.card(t, "up-list", LIST).relative().top(this.up ? 0 : SHIFT).opacity(this.up ? 1 : 0).transition("top", MOVE).transition("opacity", MOVE)
        .child(this.head([div().flex_1().text_size(TS.item).font_semibold().text_color(t.foreground).child("Usage"), this.refresh(t, "up-refresh")]))
        .child(v_flex().border_t(1).border_b(1).border_color(t.border).children(PROVIDERS.map((x) => this.listRow(t, x, now))))
        .when(Boolean(this.dashboard), (e) => e.child(this.action(t, "up-dashboard", "Forecast and History…", () => this.openDashboard())))
        .child(this.action(t, "up-manage", "Manage Accounts…", () => this.accounts()).rounded_b(9)))
      .child(div().relative().w(DETAIL).h(TALL - 2 * EDGE).flex_none().children(PROVIDERS.map((x) => this.detail(t, x, now))));
  }

  render() {
    const t = theme();
    if (this.panel) return this.panelView(t);
    const now = this.data?.now ?? Date.now() / 1000;
    // 14 px between everything: the button's gap, and its padding (8) + this gap (2) + the refresh button's padding (4).
    return h_flex().id("usage-bar").size_full().px(8).gap(2).items_center()
      .on_mouse_down("left", (e) => { this.box = e.bounds; })
      .text_size(TS.meta).bg(t.chrome).text_color(t.muted)
      .child(h_flex().id("u-open").h(20).px(8).gap(14).items_center().flex_none().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip([...PROVIDERS.map((p) => this.tip(p, this.data?.[p.id], now)), CLICK].join("\n\n")).on_click(() => this.open())
        .child("Used")
        .children(PROVIDERS.map((p) => this.provider(t, p, this.data?.[p.id]))))
      .child(div().id("u-refresh").px(4).py(2).flex().items_center().rounded(4).cursor_pointer().text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Refresh now")
        .on_click((_e, cx) => this.load(cx, true))
        .child(this.busy ? "…" : icon("refresh-cw", 12)));
  }
}
