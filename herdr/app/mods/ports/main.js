// Orca-style ports: what is listening on this computer, by workspace. The status bar shows how many ports your
// workspaces hold; a click opens the list above it (the same mod with props.panel): open one in the browser, copy its
// address, stop its process, go to its space. Programs outside your workspaces are folded under External ports and
// can't be stopped here.
//   scan.js  reads lsof / ps output and decides whose port it is
// ponytail: this computer only. Spaces on another machine need each command run there (exec's `on`) and a forwarded port to open.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, home, theme, shared, setShared, settings, props, panes, spaces, window, run, notify, knownAgents, openOverlay, closeOverlay } from "herdr";
import { TS, tint, icon, spaceName } from "./ui.js";
import { loadFolders, reposOf, place } from "./folders.js";
import { listeners, folders, parents, group } from "./scan.js";

const FOUND = "ports.scan"; // shared: { groups, external }, so the bar and the panel agree
// Every row is ROW tall, so where each one is, and how tall the list is, is known without measuring: that is what the
// highlight glides by. LIST cuts a row in half, which shows there is more to scroll to. EDGE: room for the card's shadow.
const WIDTH = 340, EDGE = 8, HEAD = 38, ROW = 30, PAD = 6, LINE = 9, LIST = PAD + LINE + ROW * 11.5, TALL = HEAD + LIST + 2 * EDGE + 2;
const SHIFT = 8, MOVE = { duration: 180, easing: "ease-out" }, QUICK = { duration: 120, easing: "ease-out" }; // MOVE: as the usage panel opens
// The press that closes the panel also lands on the bar: that click then means "close", not "open again".
let closedAt = 0;
// Rows are placed, not stacked, so that when one goes the others glide: as the card closes by as much, those below it stand still.
const put = (el, y) => el.absolute().left(6).top(y).w(WIDTH - 14).h(ROW).transition("top", MOVE);
const urlOf = (p) => `http://${p.host}:${p.port}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const pids = new Map(); // terminal -> its first process, which stays the same as long as the terminal lives
async function pidOf(terminal) {
  if (!pids.has(terminal)) {
    const r = await exec("hc", ["get", terminal, "--json"], { timeout: 5000 }).catch(() => null);
    try { pids.set(terminal, JSON.parse(r.stdout).pid); } catch {}
  }
  return pids.get(terminal);
}

const repos = new Map(); // folder -> { top, root }; a folder that isn't in a repository yet is asked again
async function repoOf(dir) {
  if (!repos.has(dir)) {
    const r = await exec("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { timeout: 5000 }).catch(() => null);
    const [top, common] = r?.code === 0 ? r.stdout.trim().split("\n") : [];
    if (common) repos.set(dir, { top, root: common.replace(/\/\.git$/, "") });
  }
}

async function scan() {
  const found = await exec("lsof", ["+c0", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], { timeout: 10000 });
  if (found.code !== 0 && found.stderr.trim()) throw new Error(found.stderr.trim().split("\n")[0]); // 1 and no message: nothing listens
  const ports = listeners(found.stdout), ps = panes(), terminals = new Map();
  const list = spaces().filter((s) => !s.machine);
  // A space made at home goes by the folder it works in now, as its name does.
  const mine = list.map((s) => ({ id: s.id, name: spaceName(s.name), path: (s.folder !== home() && s.folder) || place(s, ps) || home() }));
  const places = ((await loadFolders()).list ?? []).flatMap((f) => reposOf(f).map((path, i) => ({ name: i ? path.split("/").pop() : f.name, path: path.replace(/^~/, home()) })));
  const [cwd, parent] = await Promise.all([
    exec("lsof", ["-a", "-d", "cwd", "-p", ports.map((p) => p.pid).join(",") || "0", "-Fpn"], { timeout: 10000 }).then((r) => folders(r.stdout)),
    exec("ps", ["-axo", "pid=,ppid="], { timeout: 10000 }).then((r) => parents(r.stdout)),
    ...list.flatMap((s) => ps.filter((p) => p.terminal && s.tabs.some((tab) => tab.id === p.tab)).map(async (p) => { const pid = await pidOf(p.terminal); if (pid) terminals.set(pid, s.id); })),
  ]);
  await Promise.all([...new Set([...cwd.values(), ...mine.map((s) => s.path), ...places.map((p) => p.path)])].filter((d) => d !== "/").map(repoOf));
  const now = group(ports, { cwd, parent, terminals, repos, spaces: mine, places, home: home() });
  // Setting shared state redraws every mod, so only when a port came or went.
  if (JSON.stringify(now) !== JSON.stringify(shared(FOUND))) setShared(FOUND, now);
  return now;
}

export default class Ports extends View {
  init(_props, cx) {
    this.panel = Boolean(props()?.panel); // false: this copy is the button in the bar
    this.up = false;    // the panel has had its first layout: transitions only run on a change, so it starts out hidden
    this.over = null;   // the row under the pointer, which shows its buttons ("external": the fold)
    this.spot = PAD;    // where the highlight is, kept while it fades out
    this.still = true;  // false while the list grows or shrinks: rows slide under a resting pointer, and nothing should chase them
    this.sure = null;   // the row whose Stop was pressed once and asks again
    this.copied = null;
    this.agents = null; // process names of agent programs; null until known, when every Stop asks again
    this.load(cx);
    cx.timer.every(this.panel ? 3000 : 15000, (cx) => { if (window()?.visible) this.load(cx); });
    if (this.panel) cx.spawn(async () => { this.agents = (await knownAgents().catch(() => null))?.map((a) => a.run?.[0]?.split("/").pop()) ?? null; });
  }

  load(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      const before = this.error;
      try { await scan(); this.error = null; } catch (e) { this.error = String(e?.message ?? e); }
      this.busy = false;
      if (this.error !== before) cx.notify();
    });
  }

  async close() { if (this.panel) closedAt = Date.now(); }

  // ---------- the button ----------
  open() {
    if (Date.now() - closedAt < 400) return;
    const b = this.box, z = settings().zoom ?? 1, width = WIDTH + 2 * EDGE; // the button's place in the window, in window px
    openOverlay({ mod: "ports", kind: "popup", frame: "none", width, height: TALL,
      ...(b ? { at: { x: b.x + b.width - (width - EDGE) * z, y: b.y - TALL * z } } : {}), props: { panel: true } });
  }

  // The layout can't size a block to its content (as in status-plus).
  fit(width) {
    const px = Math.ceil(width / (settings()?.zoom ?? 1)) + 8;
    if (px !== this.px) { this.px = px; run("layout.resize", { id: "ports", px }); }
  }

  button(t, count, external) {
    return h_flex().size_full().pr(8).items_center().bg(t.chrome).text_size(TS.meta).text_color(t.dim)
      .child(h_flex().id("ports-btn").h(20).px(7).gap(6).items_center().flex_none().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(this.error ? `Ports: ${this.error}` : `Ports: ${plural(count, "workspace port")}${external ? ` · ${external} external` : ""}`)
        .on_size_change((size) => this.fit(size.width))
        .on_mouse_down("left", (e) => { this.box = e.bounds; }).on_click(() => this.open())
        .child(icon("plug", 12)).child(String(count)));
  }

  // ---------- the panel ----------
  goTo(g) {
    closeOverlay(props().overlay);
    if (g.space) run("space.select", { id: g.space });
    else run("space.new", { name: g.name, folder: g.path });
  }

  copy(p, cx) {
    cx.write_to_clipboard(urlOf(p));
    this.copied = p.key;
    cx.timer.after(1500, (cx) => { if (this.copied === p.key) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  stop(e, p, cx) {
    // The fold's arrow is in this button's column: the second click of a double-click there lands here once the rows have moved.
    // Nor may a double-click answer its own "Stop agent?".
    if (e.click_count > 1 || !this.still) return;
    // A dev server restarts in a second; stopping an agent ends its conversation's process, so that takes a second press.
    if ((this.agents?.includes(p.name) ?? true) && this.sure !== p.key) { this.sure = p.key; cx.notify(); return; }
    this.sure = null;
    cx.spawn(async (cx) => {
      try {
        // The list is seconds old: look again, and only stop a process that still holds this port for a workspace.
        const still = (await scan()).groups.flatMap((g) => g.ports).find((x) => x.key === p.key);
        if (!still) { notify({ title: `Port ${p.port} has already changed`, body: "Nothing was stopped.", level: "warning" }); return; }
        const r = await exec("kill", ["-TERM", String(still.pid)], { timeout: 5000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "kill failed");
        notify({ title: `Stopped ${p.name} on port ${p.port}`, level: "success" });
        cx.timer.after(500, (cx) => this.load(cx));
      } catch (e) { notify({ title: `Couldn't stop port ${p.port}`, body: String(e?.message ?? e), level: "error" }); }
    });
  }

  hover(key, inside, cx) {
    // Between two rows the highlight glides; coming from outside it fades in where it's needed.
    if (inside) { this.glide = this.over !== null || Date.now() - (this.leftAt ?? 0) < 60; this.over = key; }
    else if (this.over === key) { this.over = null; this.leftAt = Date.now(); } // the next row may already have reported its entry
    else return;
    this.sure = null;
    cx.notify();
  }

  fold(cx) {
    this.unfolded = !this.unfolded;
    this.folding = !this.unfolded; // the rows stay until the list has closed over them
    if (this.folding) cx.timer.after(MOVE.duration + 20, (cx) => { this.folding = false; cx.notify(); });
    cx.notify();
  }

  act(t, id, glyph, tip, action, color = t.muted) {
    return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(color).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(t.selected).text_color(t.foreground)).on_click((e, cx) => action(cx, e)).child(icon(glyph, 12));
  }

  // One port on one line. `g`: its workspace, named on the right until the buttons take that place; null for an external one.
  row(t, p, g, y) {
    const id = `pp-${p.key}`, on = this.still && this.over === p.key, copied = this.copied === p.key;
    const fade = (el, shown) => el.opacity(shown ? 1 : 0).transition("opacity", QUICK);
    return put(h_flex().id(id), y).px(8).gap(8).items_center().on_hover((inside, cx) => this.hover(p.key, inside, cx))
      .child(div().w(48).flex_none().font_family(settings().font_family ?? "JetBrains Mono").text_color(t.foreground).child(String(p.port)))
      .child(div().flex_1().min_w(0).truncate().child(p.name || `PID ${p.pid}`))
      .child(h_flex().relative().w(g ? 124 : 46).h(ROW).flex_none().items_center().justify_end()
        .when(Boolean(g), (e) => e.child(fade(div().id(`${id}-of`).max_w(124).truncate().text_size(TS.small).text_color(t.dim).child(g.name), !on)))
        .child(fade(h_flex().id(`${id}-do`).absolute().right(0).top(0).h(ROW).items_center(), on)
          .child(this.act(t, `${id}-open`, "external-link", "Open in browser", () => exec("open", [urlOf(p)]).catch(() => null)))
          .child(this.act(t, `${id}-copy`, copied ? "check" : "copy", copied ? "Copied" : `Copy ${urlOf(p)}`, (cx) => this.copy(p, cx), copied ? t.done : t.muted))
          .when(Boolean(g) && this.sure !== p.key, (e) => e
            .child(this.act(t, `${id}-go`, "folder-open", g.space ? `Go to ${g.name}` : `Open a space in ${g.name}`, () => this.goTo(g)))
            .child(this.act(t, `${id}-stop`, "trash-2", "Stop process", (cx, e) => this.stop(e, p, cx))))
          .when(Boolean(g) && this.sure === p.key, (e) => e.child(div().id(`${id}-sure`).h(20).ml(4).px(7).flex().items_center().rounded(5).text_size(TS.small).font_medium()
            .bg(tint(t.blocked, 0.18)).text_color(t.blocked).cursor_pointer().hover((s) => s.bg(tint(t.blocked, 0.3)))
            .on_click((e, cx) => this.stop(e, p, cx)).child(this.agents?.includes(p.name) ? "Stop agent?" : "Stop?")))));
  }

  view(t, found) {
    const { groups = [], external = [] } = found ?? {}, mine = groups.flatMap((g) => g.ports.map((p) => [p, g]));
    const note = this.error ? `Can't read ports: ${this.error}` : !found ? "Looking for ports…" : !mine.length ? "No ports in your workspaces" : null;
    const foldAt = PAD + ROW * (mine.length + (note ? 1 : 0)) + LINE; // where the External row is
    const all = (open) => foldAt + ROW * (1 + (open ? external.length : 0)) + PAD, tall = Math.min(LIST, all(this.unfolded)), rest = this.unfolded || this.folding;
    const i = mine.findIndex(([p]) => p.key === this.over), j = external.findIndex((p) => p.key === this.over);
    const spot = !this.still ? null : i >= 0 ? PAD + ROW * (i + (note ? 1 : 0)) : j >= 0 ? foldAt + ROW * (j + 1) : this.over === "external" ? foldAt : null;
    if (spot !== null) this.spot = spot;
    // A fixed height (a popup shrinks to its content) keeps the card standing on the bar; the see-through part counts as outside.
    return v_flex().id("ports-panel").w_full().h(TALL).p(EDGE).justify_end().text_size(TS.body).text_color(t.muted)
      .on_size_change((_size, cx) => { if (!this.up) { this.up = true; cx.notify(); } })
      .on_mouse_down("left", () => closeOverlay(props().overlay))
      .child(v_flex().id("ports-card").w(WIDTH).flex_none().rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
        .relative().top(this.up ? 0 : SHIFT).opacity(this.up ? 1 : 0).transition("top", MOVE).transition("opacity", MOVE)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().h(HEAD).flex_none().px(14).items_center().text_size(TS.item).font_semibold().text_color(t.foreground).child("Ports"))
        // The clip animates; the scroll area in it doesn't, as it needs a real height to scroll. A shorter list just doesn't fill it.
        .child(div().id("ports-clip").h(tall).flex_none().overflow_hidden().transition("height", MOVE)
          .on_size_change((size, cx) => {
            const still = Math.abs(size.height / (settings()?.zoom ?? 1) - tall) < 1;
            if (still !== this.still) { this.still = still; this.glide = false; cx.notify(); }
          })
          .child(v_flex().id("ports-list").h(LIST).overflow_y_scrollbar()
            .child(div().relative().flex_none().h(all(rest))
              .child(div().id("ports-mark").absolute().left(6).top(this.spot).w(WIDTH - 14).h(ROW).rounded(7).bg(t.hover)
                .opacity(spot === null ? 0 : 1).transition("opacity", QUICK).when(Boolean(this.glide), (e) => e.transition("top", QUICK)))
              .when(note !== null, (e) => e.child(put(h_flex().id("ports-note"), PAD).px(8).items_center().text_color(t.dim).child(div().truncate().child(note ?? ""))))
              .children(mine.map(([p, g], n) => this.row(t, p, g, PAD + ROW * (n + (note ? 1 : 0)))))
              .child(put(div().id("ports-line"), foldAt - (LINE + 1) / 2).h(1).left(14).w(WIDTH - 30).bg(t.border))
              .child(put(h_flex().id("ports-external"), foldAt).px(8).gap(6).items_center().cursor_pointer()
                .on_hover((inside, cx) => this.hover("external", inside, cx)).on_click((_e, cx) => this.fold(cx))
                .child(div().flex_1().child("External")).child(div().text_size(TS.small).text_color(t.dim).child(String(external.length)))
                .child(icon(this.unfolded ? "chevron-down" : "chevron-right", 12, t.dim)))
              .children(rest ? external.map((p, n) => this.row(t, p, null, foldAt + ROW * (n + 1))) : [])))));
  }

  render() {
    const t = theme(), found = shared(FOUND);
    const count = (found?.groups ?? []).reduce((n, g) => n + g.ports.length, 0);
    return this.panel ? this.view(t, found) : this.button(t, count, found?.external?.length ?? 0);
  }
}
