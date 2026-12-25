// Modified from Herdr's built-in `spaces` mod (Apache-2.0; see /NOTICE). Changes by herdr-ranch: folders (ported from jankeesvw/herdr-space-folders, MIT), worktrees.
// Workspace spaces: stable colored avatars, worktrees level with their checkout (a
// heading over its spaces once a worktree has more than one),
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.
//
// Folders (Herdr's own spaces mod, cloned): a folder with paths holds the spaces
// whose terminal is in one of them now, and nothing else: `cd` moves a space
// between folders. A linked worktree outside those paths shows where its main checkout
// would. One without paths holds the spaces dragged onto it. Dropped
// below the list, a space leaves its folder. A folder folds; right-click colors,
// edits or deletes it, and it starts its new spaces in its first path. A folder on this computer collects
// another machine too, with its header and spaces, when a rule matches the
// machine's name or the folder one of its spaces works in.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, machines, panes, run, openOverlay, closeOverlay, props, exec, hc, theme, shared, setShared, watchFolder, window, layout, pickFolder, home, nextCommand, appHome, notify } from "herdr";

import { TS, C, icon, statusMark, spaceName, openCommandBar, toggleSidebar } from "./ui.js";
import { reposOf, otherRules, isPlainPath, rule, place, localId, folderOf, byHand, newSpace, worktreeName, CHECKOUTS, checkoutKey, spacesAt, freeName, nameUnder } from "./folders.js";
const WORKTREES_MOD = "worktrees";
const TRAIL_W = 30;
// A logo's tile: light on a dark theme (dark marks stay visible; the theme's text color is its light tone), the raised tier on a light one.
const lightTile = (t) => { const h = String(t.background ?? "").replace("#", ""); const v = /^[0-9a-fA-F]{6}/.test(h) ? parseInt(h.slice(0, 6), 16) : 0;
  const lum = (((v >> 16) & 255) * 299 + ((v >> 8) & 255) * 587 + (v & 255) * 114) / 1000; return lum < 128 ? t.foreground : t.raised; };
const openBar = openCommandBar;

 // the right-hand column every row shares // The mod that owns worktree dialogs

// A machine's folders live in a file in its home, so every screen showing its
// spaces shows the same folders: { list: [{ id, name, folded }], of: { spaceId:
// folderId }, at }, with space ids as that machine knows them. While this runs,
// shared state holds them per machine ("" is this computer), so the sidebar, a
// folder's menu and its edit dialog see a change at once.
const FILE = "~/.config/herdr-space-folders.json";
const key = (machine) => machine ?? "";
const all = () => shared("space-folders") ?? {};
const folders = (machine) => all()[key(machine)] ?? { list: [], of: {} };
const URGENT = ["blocked", "done", "working"];
// Left padding of a row: 8 at the top, a step of 18 under a folder; a machine
// in a folder has its header at 26 and what's under it a step further, at 44.
const STEP = 18;
const indent = (folder, nested) => 8 + (nested ? 2 * STEP : 0) + (folder ? STEP : 0);

async function readFolders(machine) {
  const r = await exec("sh", ["-c", `cat ${FILE} 2>/dev/null`], { on: machine });
  try {
    const d = JSON.parse(r.stdout);
    return { list: d.list ?? [], of: d.of ?? {}, at: d.at ?? 0 };
  } catch { return null; }
}

// A new space for a folder; with none (id null), one in no folder, whichever space is in front.
const newSpaceIn = (machine, id) => newSpace({ machine, into: folders(machine).list.find((f) => f.id === id) });

const collects = (f, path) => Boolean(path) && (f.match ?? "").split(",").some((p) => rule(p)?.test(path));

// The folder on this computer that takes in another machine: the first whose
// rules match its name ("vm-*") or the folder one of its spaces works in. Not
// the deepest: a machine's name is no path, so its depth says nothing.
function machineFolder(m, rows, ps) {
  return folders(null).list.find((f) => collects(f, m) || rows.some((r) => collects(f, place(r.w, ps))))?.id ?? null;
}

function saveFolders(machine, data) {
  const next = { list: data.list, of: data.of, at: Date.now() };
  setShared("space-folders", { ...all(), [key(machine)]: next });
  exec("sh", ["-c", `mkdir -p ~/.config && printf '%s\\n' "$1" > ${FILE}.tmp && mv ${FILE}.tmp ${FILE}`, "sh", JSON.stringify(next)], { on: machine })
    .catch(() => null);
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Space rows copy sheet-side's (Herdr's default sidebar), which exports nothing a mod could import.
const rowHeight = ({ title }) => (title ? 28 : 30); // title: under a worktree's heading
const SIDE_MIN = 48; // a name and its git tail never shrink below this
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// The stored color names a folder or space can pick, in the order of ui.js's C(t).tile.
const MARKS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
// What a stored color name looks like on a folder tile: the shared tile color (null when it isn't one).
const markColor = (t, name) => { const i = MARKS.indexOf(name); return i < 0 ? null : C(t).tile[i]; };

const NEW_FOLDER = "New folder";

// A path's last folder name: "~/Projects/herdr/" gives "herdr"; "~" or "/" give "".
const lastPart = (p) => {
  const part = p.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return part === "~" ? "" : part;
};

export default class Spaces extends View {
  init(_props, cx) {
    this.logos = {};
    // Orca's "N hidden worktrees": per repo root, its linked worktrees (path, branch, last commit), refreshed each minute.
    this.trees = {};
    this.treesOpen = new Set();
    if (!props()?.overlay) {
      const refreshTrees = (cx) => cx.spawn(async (cx) => { await this.loadTrees().catch(() => null); cx.notify(); });
      refreshTrees(cx);
      cx.timer.every(60000, (cx) => refreshTrees(cx));
    }
    if (!props()?.overlay) {
      const logos = (cx) => cx.spawn(async (cx) => { await this.findLogos().catch(() => null); cx.notify(); });
      logos(cx);
      cx.timer.every(60000, (cx) => logos(cx));
    }
    // As an overlay of the sidebar: a folder's menu, or the dialog editing one.
    const { folderMenu, edit, machine = null, fresh = false, overlay } = props() ?? {};
    if (folderMenu) { this.folderMenu = { id: folderMenu, machine, overlay }; return; }
    if (props()?.spaceMenu) { this.spaceMenu = { ...props(), overlay }; return; }
    if (edit) {
      const f = folders(machine).list.find((x) => x.id === edit) ?? { name: NEW_FOLDER };
      this.editing = { id: edit, machine, fresh, overlay };
      this.name = InputState.new({ value: f.name ?? "" });
      // The folders (repos) it is made of: the first is where its "New space here" opens; New agent asks which one
      // when there are several. Stored as before: `path` is the first, `match` lists them all, then the other rules.
      this.repos = reposOf(f);
      this.path = InputState.new({ value: "", placeholder: this.repos.length ? "Add another folder, e.g. ~/code/api" : "e.g. ~/Documents/github.com/owner/repo" });
      this.match = InputState.new({ value: otherRules(f).join(", "), placeholder: "e.g. wbso-ai, ~/code/client-*" });
      this.editNote = null;
      // The name follows the first folder's last part while it's still the default
      // (or already that part); typing a name of its own stops that.
      const named = (n) => !n || n === NEW_FOLDER || n === lastPart(this.repos[0] ?? this.path.value());
      this.nameMirror = named(this.name.value());
      this.path.on("change", (_e, cx) => { this.editNote = null; this.follow(); cx.notify(); });
      this.name.on("change", () => { this.nameMirror = named(this.name.value()); });
      // Enter in the path box adds it; with the box empty (and in the other boxes) it saves.
      this.path.on("submit", (_e, cx) => { if (this.path.value().trim()) { this.addRepo(this.path.value()); cx.notify(); } else this.saveFolder(); });
      for (const input of [this.name, this.match]) input.on("submit", () => this.saveFolder());
      this.name.set_selected_range({ start: 0, end: this.name.value().length });
      this.name.focus();
      cx.timer.after(300, () => this.name.focus());
      return;
    }
    this.overFolder = null;
    this.moving = null; // a folder being dragged: { machine, id, index }
    this.overMove = null;
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    // The space in front at the last look and the folder it showed in, so a
    // space made from there (a key, the palette) can join it (see join).
    this.known = new Set(spaces().map((s) => s.id));
    this.front = null;
    this.coming = {}; // a new space -> { at, from: this.front then }
    this.landing = {}; // a new space -> when it came, until git says whether it's a worktree (see reveal)
    this.tidied = {}; // a space -> { at, name }: the name it was last given (see tidyNames)
    this.shut = new Set(JSON.parse(localStorage.getItem("worktrees.folded") ?? "[]")); // worktrees whose spaces are folded away
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Another screen may have changed them: read every machine's file again now and then.
    this.loadFolders(cx);
    cx.timer.every(15000, cx => this.loadFolders(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    // "space-folders.next" and ".prev" in keys.json: the next space down the
    // list as it shows, where Herdr's own space.next goes by its own order.
    this.seen = [];
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand()).split(".").pop();
        if (c === "next" || c === "prev") this.step(c === "next" ? 1 : -1);
        cx.notify();
      }
    });
  }

  // One space down (1) or up (-1) from the one in front, past the spaces in
  // folded folders and machines, round from the end to the top.
  step(dir) {
    const seen = this.seen, len = seen.length;
    if (!len) return;
    const at = seen.findIndex((s) => s.id === spaces().find((w) => w.active)?.id);
    const from = at >= 0 ? at : dir > 0 ? -1 : len;
    for (let n = 1; n <= len; n++) {
      const s = seen[(((from + dir * n) % len) + len) % len];
      if (s.shown) { run("space.select", { id: s.id }); return; }
    }
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    this.closed(sp);
    this.join(sp, now, this.adopt(sp, now));
    this.reveal(sp, now);
    this.tidyNames(sp, now);
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), top: top.stdout.trim(), linked: repo !== `${top.stdout.trim()}/.git`, main: null };
      // A submodule's top differs from its .git too, but that is no main checkout's.
      if (info.linked && repo.endsWith("/.git")) info.main = repo.slice(0, -5);
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      this.keepCheckout(on, info);
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  // Tells every mod's folderOf where a worktree's main checkout is, and forgets the worktrees no space is in.
  // Written only when it changed: shared state redraws every mod.
  keepCheckout(on, { top, main }) {
    const was = shared(CHECKOUTS) ?? {}, ps = panes(), here = checkoutKey(on, top);
    const open = spaces().map((s) => `${checkoutKey(s.machine, place(s, ps))}/`);
    const next = Object.fromEntries(Object.entries(was).filter(([k]) => k !== here && open.some((o) => o.startsWith(k + "/"))));
    if (main) next[here] = main;
    const flat = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    if (flat(next) !== flat(was)) setShared(CHECKOUTS, next);
  }

  // A worktree space opened just now unfolds the folder it lands in, once git has said which that is. One at a
  // time: several at once are a machine coming in, or Herdr starting.
  reveal(sp, now) {
    for (const [id, at] of Object.entries(this.landing)) {
      const s = sp.find((x) => x.id === id), g = s && this.git[where(s, panes())];
      if (g === undefined && s && now - at < 5000) continue;
      delete this.landing[id];
      if (!g?.main) continue;
      this.foldTree(this.treeKey(s, g), false);
      const machine = s.machine ?? null, f = folders(machine), into = folderOf(s, f, panes());
      if (f.list.some((x) => x.id === into && x.folded)) this.toggleFolder(machine, into);
    }
  }

  // A worktree's space goes by its branch, readable (see worktreeName), as its real name: the Agents list, the
  // command bar and notifications show that one. Only a space still called exactly after its branch, or made in the
  // worktree and never named; a name someone typed stays. Spaces sharing a worktree are numbered (see freeName),
  // and the last one left loses its number.
  tidyNames(sp, now) {
    const ps = panes();
    // Another machine can take a while to answer: a name on its way counts as the space's, and isn't sent again.
    const given = (s) => { const last = this.tidied[s.id]; return last && last.name !== s.name && now - last.at < 10000 ? last.name : null; };
    for (const s of sp) {
      const g = this.git[where(s, ps)];
      if (!g?.main || !g.branch || g.branch === "(detached)") continue;
      const madeHere = s.folder === g.top || s.folder?.startsWith(g.top + "/");
      const title = worktreeName(g.branch);
      const others = spacesAt(sp, ps, s.machine, g.top).filter((x) => x.id !== s.id).map((x) => given(x) ?? x.name);
      const lone = !others.length && nameUnder(title, s.name) !== s.name;
      if (s.name !== g.branch && (s.named || !madeHere) && !lone) continue;
      const name = freeName(title, others);
      if (name === s.name || given(s)) continue;
      this.tidied[s.id] = { at: now, name };
      run("space.rename", { id: s.id, name });
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  // ---- folders ----

  // Each machine's file, read again; a newer copy here (a save on its way) wins.
  loadFolders(cx) {
    const names = [null, ...this.machines.filter((m) => m.state === "connected").map((m) => m.name)];
    cx.spawn(async (cx) => {
      for (const m of names) {
        const read = await readFolders(m).catch(() => null), now = all()[key(m)];
        if (read && (!now || read.at > now.at)) setShared("space-folders", { ...all(), [key(m)]: read });
      }
      cx.notify();
    });
  }

  // A new folder is only made when its dialog is saved; cancelled, nothing's left.
  newFolder(machine) {
    const id = `f${Date.now().toString(36)}`;
    openOverlay({ mod: "space-folders", kind: "dialog", width: 460, props: { edit: id, machine, fresh: true } });
  }

  reorder(machine, from, to) {
    const f = folders(machine), list = [...f.list], i = list.findIndex((x) => x.id === from), j = list.findIndex((x) => x.id === to);
    if (i < 0 || j < 0) return;
    list.splice(j, 0, ...list.splice(i, 1));
    saveFolders(machine, { ...f, list });
  }

  // One of the spaces' avatar colors, or null for grey.
  paint(machine, id, color) {
    const f = folders(machine);
    saveFolders(machine, { ...f, list: f.list.map((x) => x.id === id ? { ...x, color } : x) });
  }

  toggleFolder(machine, id) {
    const f = folders(machine);
    saveFolders(machine, { ...f, list: f.list.map((x) => x.id === id ? { ...x, folded: !x.folded } : x) });
  }

  // A space dropped into a folder (or out of one, with null): only one of its own
  // machine's. False when it can't go there: a folder with paths takes only the
  // spaces working in them. Out of a folder its rules would put it in, it stays out ("").
  drop(index, id) {
    const s = spaces()[index], machine = s?.machine ?? null, f = folders(machine), to = f.list.find((x) => x.id === id);
    if (!s || (id && !to)) return false;
    // Moved within the folder it shows in (a worktree shows in its checkout's): nothing to change.
    if ((this.seen.find((e) => e.id === s.id)?.folder ?? null) === id) return true;
    const of = { ...f.of };
    delete of[localId(s)];
    const own = folderOf(s, { list: f.list, of }, panes());
    if (to && byHand(to)) of[localId(s)] = id;
    else if (to && own !== id) {
      notify({ title: `${spaceName(s.name)} isn't in ${to.name}`, body: `${to.name} holds the spaces whose terminal is in ${[...reposOf(to), ...otherRules(to)].join(" or ")}. cd there and it moves in by itself.` });
      return false;
    } else if (!to && own) of[localId(s)] = "";
    saveFolders(machine, { ...f, of });
    return true;
  }

  // The space newSpace asked for: the first new one on that machine, once Herdr has
  // made it. Its folder unfolds to show it, and one that goes by hand gets it put
  // in. Returns its id, also for one made in no folder (a machine's +), so join leaves it alone.
  adopt(sp, now) {
    const want = shared("space-folders.new");
    if (!want) return null;
    // In no folder, Herdr picks the machine (the one in front): any will do.
    const on = (s) => !want.id || (s.machine ?? null) === (want.machine ?? null);
    const before = new Set(want.before), fresh = sp.find((s) => !before.has(s.id) && on(s));
    if (fresh || now > want.until) setShared("space-folders.new", null);
    if (!fresh) return null;
    const f = folders(want.machine), to = f.list.find((x) => x.id === want.id);
    if (to && (to.folded || byHand(to))) {
      saveFolders(want.machine, { list: f.list.map((x) => x === to ? { ...x, folded: false } : x), of: byHand(to) ? { ...f.of, [localId(fresh)]: to.id } : f.of });
    }
    return fresh.id;
  }

  // A space made from the one in front (Herdr's new-space keys, the palette)
  // goes right under it (see settle): a new space that comes up in front
  // within a few seconds, on the same machine, the only one that appeared then.
  // Not one a + made (`made`), nor the spaces of a machine coming in.
  join(sp, now, made) {
    const fresh = sp.filter((s) => !this.known.has(s.id));
    for (const s of fresh) {
      this.known.add(s.id);
      if (fresh.length === 1 && this.ready[s.machine ?? null]) this.landing[s.id] = now;
      if (fresh.length === 1 && s.id !== made && this.front) this.coming[s.id] = { at: now, from: this.front };
    }
    for (const [id, c] of Object.entries(this.coming)) if (now - c.at > 3000) delete this.coming[id];
    const front = sp.find((s) => s.active), c = front && this.coming[front.id];
    // Not before git has answered: a worktree's folder is its repo's, not the one it was made from.
    if (c && (where(front, panes()) in this.git || now - c.at > 2500)) {
      delete this.coming[front.id];
      if ((front.machine ?? null) === c.from.machine) this.settle(sp, front, c.from);
    }
    // A space just made isn't where the next one comes from until it shows.
    if (front && !fresh.some((s) => s.id === front.id)) {
      const machine = front.machine ?? null, shown = this.seen.find((e) => e.id === front.id);
      this.front = { id: front.id, machine, folder: shown ? shown.folder : folderOf(front, folders(machine), panes()), near: this.near(front.id) };
    }
  }

  // A new space `s` under the space it was made from: after it in Herdr's order,
  // which the list keeps inside a folder (a checkout's worktrees stay between
  // them), and in its folder when that one goes by hand. space.move's index is
  // where it ends up, from 1. Not a space that belongs in another folder.
  settle(sp, s, from) {
    const f = folders(from.machine), own = folderOf(s, f, panes());
    if (own !== from.folder) {
      const to = f.list.find((x) => x.id === from.folder);
      if (own || !to || !byHand(to)) return;
      saveFolders(from.machine, { ...f, of: { ...f.of, [localId(s)]: to.id } });
    }
    const i = sp.findIndex((w) => w.id === from.id), j = sp.findIndex((w) => w.id === s.id);
    if (i >= 0 && j >= 0 && j !== i + 1) run("space.move", { id: s.id, index: j > i ? i + 2 : i + 1 });
  }

  // Where to go when this space closes: the space shown above it in the list,
  // else the one below. Spaces in folded folders don't count.
  near(id) {
    const list = this.seen.filter((e) => e.shown || e.id === id), i = list.findIndex((e) => e.id === id);
    return i < 0 ? null : (list[i - 1] ?? list[i + 1])?.id ?? null;
  }

  // The space in front is gone (closed): show the one above it in the list,
  // where Herdr picks by its own order, which folders don't change.
  closed(sp) {
    const was = this.front;
    if (!was?.id || sp.some((s) => s.id === was.id)) return;
    this.front = null;
    if (was.near && sp.some((s) => s.id === was.near)) run("space.select", { id: was.near });
  }

  saveFolder() {
    const { id, machine, fresh, overlay } = this.editing, f = folders(machine);
    const typed = this.path.value().trim();
    const repos = [...this.repos, ...(typed && isPlainPath(typed) && !this.repos.includes(this.short(typed)) ? [this.short(typed)] : [])];
    const others = this.match.value().split(",").map((x) => x.trim()).filter((x) => x && !repos.includes(x));
    const name = this.name.value().trim(), path = repos[0] ?? null, match = [...repos, ...others].join(", ") || null;
    // A folder deleted while its dialog was open isn't made again; a new one is made now.
    const list = fresh && !f.list.some((x) => x.id === id) ? [...f.list, { id, name: NEW_FOLDER, folded: false }] : f.list;
    saveFolders(machine, { ...f, list: list.map((x) => x.id === id ? { ...x, name: name || x.name, path, match } : x) });
    closeOverlay(overlay);
  }
  follow() {
    const part = lastPart(this.repos[0] ?? this.path.value());
    if (this.nameMirror && part && part !== this.name.value()) this.name.set_value(part);
  }
  // A path as it is kept: "~" for this computer's home, no trailing slash.
  short(p) {
    const q = p.trim().replace(/(.)\/+$/, "$1");
    return !this.editing.machine && (q === home() || q.startsWith(home() + "/")) ? `~${q.slice(home().length)}` : q;
  }
  addRepo(p) {
    const q = this.short(p);
    if (!isPlainPath(q)) { this.editNote = 'A folder starts with ~ or /. A name or a pattern with * goes in "Also collect spaces from".'; return; }
    if (!this.repos.includes(q)) this.repos.push(q);
    this.path.set_value(""); this.path.set_placeholder?.("Add another folder, e.g. ~/code/api");
    this.editNote = null;
    this.follow();
  }
  choose(cx) {
    cx.spawn(async (cx) => {
      const picked = await pickFolder({ prompt: "A folder of this group" });
      if (!picked) return;
      this.addRepo(picked);
      cx.notify();
    });
  }

  // The worktree a space is in, as the list keys it.
  treeKey(w, g) { return checkoutKey(w.machine, g.top); }
  foldTree(k, shut) {
    if (this.shut.has(k) === shut) return;
    shut ? this.shut.add(k) : this.shut.delete(k);
    localStorage.setItem("worktrees.folded", JSON.stringify([...this.shut]));
  }

  // A worktree with several spaces open is one entry, where its first space is: a heading, its spaces under it.
  // With one space it is that space's row.
  entries(rows, draw, { t, collapsed, away }) {
    const by = new Map();
    for (const r of rows) {
      const k = r.g?.main ? this.treeKey(r.w, r.g) : r.w.id;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(r);
    }
    return [...by].flatMap(([k, own]) => {
      if (own.length < 2 || collapsed) return own.flatMap((r) => draw(r, away));
      const shut = this.shut.has(k), title = worktreeName(own[0].g.branch ?? "detached");
      return [...(away ? [] : [this.treeHead(k, own, title, shut, t)]), ...own.flatMap((r) => draw({ ...r, title }, away || shut))];
    });
  }

  // A machine's folders, each with its spaces and the machines it takes in,
  // then the spaces in none. A worktree no folder takes goes with its checkout's space, if that was put in one by hand.
  // Every space goes in `seen` in this order, folded away (`hidden`) or not,
  // for the keys that step through the list.
  foldered(rows, machine, t, collapsed, { guests = [], nested = false, hidden = false, seen = [] } = {}) {
    const draw = (r, away) => {
      seen.push({ id: r.w.id, shown: !away, folder: r.folder });
      if (away) return [];
      if (collapsed) return [this.compact(r, t)];
      return [this.row(r, t), ...this.hiddenTrees(r, t)];
    };
    const f = folders(machine), { list } = f, ps = panes();
    const ofMain = {}; // a repo -> the folder its checkout's space shows in
    for (const r of rows) if (r.g && !r.g.linked) ofMain[r.g.repo] ??= folderOf(r.w, f, ps);
    const placed = rows.map((r) => {
      const follows = r.g?.main && f.of[localId(r.w)] === undefined;
      return { ...r, folder: folderOf(r.w, f, ps) ?? (follows ? ofMain[r.g.repo] : null) ?? null, nested };
    });
    return [
      ...list.flatMap((f, n) => {
        const inside = placed.filter((r) => r.folder === f.id);
        const visitors = guests.filter((g) => g.folder === f.id);
        const counted = [...inside, ...visitors.flatMap((g) => g.rows)];
        const away = hidden || f.folded;
        return [
          ...(hidden ? [] : [this.folderHead(f, n, machine, counted, t, collapsed, nested)]),
          ...this.entries(inside, draw, { t, collapsed, away }),
          ...visitors.flatMap((g) => this.machineSection(g.m, g.rows, t, collapsed, { nested: true, hidden: away, seen })),
        ];
      }),
      // Spaces in no folder: "Recent", under the folders.
      ...(() => {
        const loose = this.entries(placed.filter((r) => !r.folder), draw, { t, collapsed, away: hidden });
        const head = loose.length && list.length && !collapsed && !hidden && !nested
          ? [div().h(24).mt(8).px(8).flex().items_center().flex_none().text_size(11).font_semibold().text_color(t.dim).child("Recent")] : [];
        return [...head, ...loose];
      })(),
    ];
  }

  // Linked worktrees of each repo behind a space (main checkouts only; local machine).
  async loadTrees() {
    const roots = new Set();
    for (const g of Object.values(this.git ?? {})) {
      try { const [on, common] = JSON.parse(g?.repo ?? "[]"); if (!on && common?.endsWith("/.git")) roots.add(common.slice(0, -5)); } catch {}
    }
    const out = {};
    for (const root of roots) {
      const r = await exec("git", ["-C", root, "worktree", "list", "--porcelain"], { timeout: 8000 }).catch(() => null);
      const list = []; let cur = null;
      for (const line of (r?.code === 0 ? r.stdout : "").split("\n")) {
        if (line.startsWith("worktree ")) { cur = { path: line.slice(9), branch: null, prunable: false }; list.push(cur); }
        else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
        else if (cur && line.startsWith("prunable")) cur.prunable = true;
      }
      const linked = list.slice(1).filter((w) => !w.prunable);
      for (const w of linked) {
        const l = await exec("git", ["-C", w.path, "log", "-1", "--format=%ct"], { timeout: 4000 }).catch(() => null);
        w.last = Number(l?.stdout?.trim()) || null;
      }
      out[root] = linked;
    }
    this.trees = out;
  }

  // Under a repo's own row: its worktrees that have no space open, folded behind one row; a click opens one.
  hiddenTrees(r, t) {
    const g = r.g;
    if (!g || g.linked || r.w.machine) return [];
    let root = null;
    try { const [, common] = JSON.parse(g.repo ?? "[]"); if (common?.endsWith("/.git")) root = common.slice(0, -5); } catch {}
    const ps = panes();
    const opened = spaces().filter((x) => !x.machine).map((x) => place(x, ps)).filter(Boolean);
    const hidden = (this.trees[root] ?? []).filter((w) => !opened.some((d) => d === w.path || d.startsWith(w.path + "/")));
    if (!hidden.length) return [];
    const pad = indent(r.folder, r.nested) + 8;
    const open = this.treesOpen.has(root);
    const ago = (s) => { if (!s) return ""; const d = Date.now() / 1000 - s; return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : `${Math.round(d / 86400)}d`; };
    const head = h_flex().id(`htree-${r.w.id}`).h(22).pl(pad).pr(8).gap(6).items_center().rounded(6).cursor_pointer().flex_none()
      .text_size(TS.meta).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.muted))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); open ? this.treesOpen.delete(root) : this.treesOpen.add(root); cx.notify(); })
      .child(div().flex_1().child(`${hidden.length} worktree${hidden.length === 1 ? "" : "s"} not open`))
      .child(h_flex().w(TRAIL_W).flex_none().justify_end().child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim)));
    if (!open) return [head];
    return [head, ...hidden.map((w, k) => h_flex().id(`htree-${r.w.id}-${k}`).h(24).pl(pad).pr(8).gap(6).items_center().rounded(6).cursor_pointer().flex_none()
      .hover((s) => s.bg(t.hover)).tooltip(`${[w.branch, w.path.replace(home(), "~")].filter(Boolean).join(" · ")} — click to open a space here`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { name: w.branch ? worktreeName(w.branch) : w.path.split("/").pop(), folder: w.path }); })
      .child(div().w(14).flex_none().flex().justify_center().child(svg("mods/workspace-chrome/branch.svg").size(12).text_color(t.dim)))
      .child(div().flex_1().min_w(0).truncate().text_size(TS.body).text_color(t.muted).child(w.branch ? worktreeName(w.branch) : "(detached)"))
      .child(div().flex_none().w(26).text_right().text_size(TS.meta).text_color(t.dim).child(ago(w.last)))
      .child(div().w(TRAIL_W - 26 > 0 ? 4 : 0).flex_none()))];
  }

  // Every row ends the same way: a fixed-width column with its one button on hover (a folder's +, a space's ⋯), so
  // buttons and badges line up down the whole list.
  trail() { return h_flex().w(TRAIL_W).flex_none().justify_end().items_center(); }
  more(t, id, tip, open) {
    return div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim)
      .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); open(); }).child(svg("mods/space-folders/more.svg").size(14));
  }

  folderHead(f, n, machine, inside, t, collapsed, nested = false) {
    const status = URGENT.find((s) => inside.some((r) => r.w.status === s));
    const target = this.pressed !== null && this.overFolder === f.id;
    // A folder dragged over this one: a line where it would go, as for spaces.
    const moving = this.moving, aimed = moving && moving.id !== f.id && this.overMove === f.id;
    // As tall as a space's row, with an 18px tile where a space has its avatar.
    const head = h_flex().relative().id(`folder-${f.id}`).h(28).mt(n > 0 ? 6 : 0).flex_none().px(collapsed ? 2 : 8).when(!collapsed, (el) => el.pl(indent(null, nested))).gap(9).items_center().rounded(8)
      .text_color(t.foreground).cursor_pointer()
      .when(target, (el) => el.bg(t.selected).border_1().border_color(t.accent))
      .when(!target, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(moving) && moving.id === f.id && this.overMove !== f.id, (el) => el.opacity(0.5))
      .when(Boolean(aimed), (el) => el.child(div().absolute().left(0).right(0).h(2).bg(t.accent)
        .when(moving.index < n, (line) => line.bottom(0)).when(moving.index > n, (line) => line.top(0))))
      .on_mouse_down("left", () => { this.moving = { machine, id: f.id, index: n }; this.overMove = f.id; })
      .on_mouse_move((_e, cx) => {
        if (this.pressed !== null && this.overFolder !== f.id) { this.overFolder = f.id; this.over = null; cx.notify(); }
        const over = this.moving && (this.moving.machine ?? null) === (machine ?? null) ? f.id : null;
        if (this.moving && this.overMove !== over) { this.overMove = over; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed !== null) this.drop(this.pressed, f.id);
        else if (this.moving && this.moving.id !== f.id && this.overMove === f.id) this.reorder(machine, this.moving.id, f.id);
        this.pressed = null; this.over = null; this.overFolder = null; this.moving = null; this.overMove = null;
        cx.notify();
      })
      .on_hover((h, cx) => { if (h) this.hoveredFolder = f.id; else if (this.hoveredFolder === f.id) this.hoveredFolder = null; cx.notify(); })
      .on_click(() => this.toggleFolder(machine, f.id))
      .on_mouse_down("right", () => openOverlay({ mod: "space-folders", kind: "popup", width: 210, height: 140, props: { folderMenu: f.id, machine } }));
    // Orca-style: a thin folder outline (open when expanded) in the folder's color, or the project's own logo when
    // one is found (this.logos); the name in bold; count and + only while hovered.
    const hue = f.color ? (markColor(t, f.color) ?? f.color) : t.muted;
    const logo = this.logos?.[f.id];
    const mark = h_flex().size(18).flex_none().items_center().justify_center()
      .child(logo ? h_flex().size(16).rounded(4).bg(lightTile(t)).items_center().justify_center().child(image(logo).w(12).h(12))
        : svg(f.folded ? "mods/workspace-chrome/folder.svg" : "mods/space-folders/folder-open.svg").size(15).text_color(hue));
    if (collapsed) return head.justify_center().child(mark);
    const hover = this.hoveredFolder === f.id;
    return head
      .child(mark)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(f.name))
      // Folded, it still says when something in it is running or needs you.
      .when(f.folded && Boolean(status), (el) => el.child(statusMark(t, status)))
      .when(hover, (el) => el.child(div().flex_none().text_size(TS.meta).text_color(t.dim).tooltip(`${inside.length} space${inside.length === 1 ? "" : "s"}`).child(String(inside.length))))
      // + starts things, a right-click changes the folder itself; clicking the row folds it (Orca-style). The command
      // bar only knows this computer's folders, so on another machine + opens a space there straight away.
      .child(this.trail().when(hover, (el) => el.child(div().id(`folder-add-${f.id}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).bg(t.raised).text_color(t.foreground)
        .hover((s) => s.bg(t.selected)).tooltip(`${machine ? "New space" : "Start something"} in ${f.name} (right-click: color, edit, delete)`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_up("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); if (machine) newSpaceIn(machine, f.id); else openBar({ folder: { id: f.id, name: f.name, path: f.path ?? null, match: f.match ?? null } }); }).child(icon("plus", 13)))));
  }

  // Each folder's logo, Orca-style: a favicon / app icon found in the folder's path or the repos of its spaces,
  // copied under the app folder (image() reads only there). Looked up when folders change, at most every minute.
  async findLogos() {
    const f = folders(null), ps = panes(), out = {};
    const NAMES = ["favicon.svg", "favicon.png", "apple-touch-icon.png", "icon.png", "logo.svg", "logo.png"];
    const DIRS = ["", "public/", "static/", "assets/", "src-tauri/icons/", "app/", "src/app/", "resources/"];
    await exec("mkdir", ["-p", `${appHome()}/ranch/logos`]).catch(() => null);
    for (const fo of f.list ?? []) {
      const roots = [];
      if (fo.path) roots.push(fo.path.replace(/^~/, home()));
      for (const s of spaces().filter((x) => !x.machine && folderOf(x, f, ps) === fo.id)) { const d = place(s, ps); if (d) roots.push(d); }
      let found = null;
      for (const r of roots) {
        const subs = (await exec("find", [r, "-mindepth", "1", "-maxdepth", "1", "-type", "d", "-not", "-name", ".*", "-not", "-name", "node_modules"], { timeout: 3000 }).catch(() => null))?.stdout.split("\n").filter(Boolean).slice(0, 12) ?? [];
        for (const base of [r, ...subs]) {
          for (const d of DIRS) for (const n of NAMES) {
            if (found) break;
            const p = `${base}/${d}${n}`;
            if ((await exec("test", ["-f", p]).catch(() => null))?.code === 0) found = p;
          }
          if (found) break;
        }
        if (found) break;
      }
      if (found) {
        const ext = found.split(".").pop();
        const rel = `ranch/logos/${fo.id}.${ext}`;
        if ((await exec("cp", ["-f", found, `${appHome()}/${rel}`]).catch(() => null))?.code === 0) out[fo.id] = rel;
      }
    }
    this.logos = out;
  }

  // A folder's right-click menu: only what changes the folder. Starting something in it is its +.
  folderMenuView(t) {
    const { id, machine, overlay } = this.folderMenu;
    const item = (key, label, action) => div().id(key).h(32).px(10).flex().items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => { closeOverlay(overlay); action(); }).child(label);
    const current = folders(machine).list.find((x) => x.id === id)?.color ?? null;
    const swatch = (color) => div().id(`folder-color-${color ?? "grey"}`).size(20).flex_none().rounded(10).cursor_pointer()
      .bg(color ? markColor(t, color) : t.dim).border_2().border_color(color === current ? t.foreground : t.popover)
      .hover((s) => s.border_color(t.muted)).on_click(() => { this.paint(machine, id, color); closeOverlay(overlay); });
    return v_flex().id("folder-menu").size_full().p(5).gap(1).bg(t.popover).text_color(t.foreground).text_size(TS.item)
      .child(h_flex().px(8).pt(6).pb(8).gap(6).items_center().children([null, ...MARKS].map(swatch)))
      .child(item("folder-edit", "Edit folder…", () => openOverlay({ mod: "space-folders", kind: "dialog", width: 460, props: { edit: id, machine } })))
      .child(item("folder-delete", "Delete folder", () => {
        const f = folders(machine);
        saveFolders(machine, { list: f.list.filter((x) => x.id !== id), of: Object.fromEntries(Object.entries(f.of).filter(([, v]) => v !== id)) });
      }));
  }

  editView(t) {
    const { machine, overlay } = this.editing;
    const button = (key, label, primary, action) => h_flex().id(key).h(32).px(14).flex_none().items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? C(t).on.solid : t.foreground)
      .text_size(TS.item).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action).child(label);
    const field = (label, input, hint, extra = null) => v_flex().gap(6)
      .child(div().text_size(TS.body).font_medium().text_color(t.muted).child(label))
      .child(h_flex().gap(8)
        .child(div().flex_1().min_w(0).h(34).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
          .child(Input.new(input).w_full().text_size(TS.item).text_color(t.foreground)))
        .when(Boolean(extra), (el) => el.child(extra)))
      .when(Boolean(hint), (el) => el.child(div().text_size(TS.body).text_color(t.dim).child(hint)));
    const repoRow = (p, i) => h_flex().id(`repo-${i}`).h(32).flex_none().px(10).gap(8).items_center()
      .when(i < this.repos.length - 1, (el) => el.border_b(1).border_color(t.border))
      .child(icon("folder", 13, t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(TS.item).child(p))
      .when(i === 0 && this.repos.length > 1, (el) => el.child(div().flex_none().text_size(TS.small).text_color(t.dim).child("new spaces start here")))
      .when(i > 0, (el) => el.child(div().id(`repo-first-${i}`).flex_none().px(6).h(20).flex().items_center().rounded(5).text_size(TS.small).text_color(t.muted).cursor_pointer()
        .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("New spaces start here")
        .on_click((_e, cx) => { this.repos = [p, ...this.repos.filter((x) => x !== p)]; this.follow(); cx.notify(); }).child("Make first")))
      .child(div().id(`repo-rm-${i}`).flex_none().size(20).flex().items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer()
        .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("Remove from this folder")
        .on_click((_e, cx) => { this.repos = this.repos.filter((x) => x !== p); this.follow(); cx.notify(); }).child(icon("x", 12)));
    return v_flex().id("folder-edit").w_full().p(20).gap(16).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .child(div().text_size(TS.title).font_semibold().child("Edit folder"))
      .child(field("Name", this.name, null))
      .child(v_flex().gap(6)
        .child(div().text_size(TS.body).font_medium().text_color(t.muted).child("Folders in it"))
        // A fixed height, so adding one doesn't change the dialog's size.
        .child(v_flex().id("folder-repos").h(100).rounded(8).border_1().border_color(t.border).bg(t.background).overflow_y_scrollbar()
          .when(!this.repos.length, (el) => el.child(div().px(10).py(9).text_size(TS.body).text_color(t.dim).child("None yet. Add the repository or folder this group is about.")))
          .children(this.repos.map(repoRow)))
        .child(h_flex().gap(8)
          .child(div().flex_1().min_w(0).h(34).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
            .child(Input.new(this.path).w_full().text_size(TS.item).text_color(t.foreground)))
          .when(!machine, (el) => el.child(button("folder-choose", "Choose…", false, (_e, cx) => this.choose(cx))))
          .child(button("folder-add", "Add", false, (_e, cx) => { if (this.path.value().trim()) this.addRepo(this.path.value()); cx.notify(); })))
        .child(div().text_size(TS.body).text_color(this.editNote ? C(t).status.blocked : t.dim)
          .child(this.editNote ?? "Shows the spaces whose terminal is in one of these, or in a worktree of one; cd moves a space in or out. With several, + asks which one; New space here opens in the first.")))
      .child(field("Also collect spaces from", this.match,
        "Optional, comma-separated: a folder name at any depth like wbso-ai, or a pattern like ~/code/client-*."))
      .child(h_flex().pt(4).gap(8).justify_end()
        .child(button("folder-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(button("folder-save", "Save", true, () => this.saveFolder())));
  }

  // Spaces in Herdr's order, the one dragging a row changes.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    return sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null })).filter((r) => this.shown.has(r.w.id));
  }

  // Whether a machine's spaces are still coming in.
  machineLoading(m) {
    const layout = machines().find(k => k.name === m)?.layout;
    return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
      || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
  }

  loadingRow(m, t, collapsed) {
    return div().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(8).text_size(TS.body).text_color(t.dim).child(collapsed ? "…" : "Loading…");
  }

  // A machine's header and, unless it's folded, its folders and spaces. In a
  // folder on this computer (`nested`) the header is indented like the
  // folder's spaces, and the machine's folders and spaces a step further (see indent).
  machineSection(m, mine, t, collapsed, { nested = false, guests = [], hidden = false, seen = [] } = {}) {
    const machine = this.machines.find(k => k.name === m);
    const connected = !m || machine?.state === "connected";
    const folded = this.folded.has(m);
    const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().pl(collapsed ? 2 : nested ? 26 : 8).pr(collapsed ? 2 : 8).gap(7).items_center().text_size(TS.meta).text_color(t.dim)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => {
        folded ? this.folded.delete(m) : this.folded.add(m);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none())
      .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
        .when(!connected, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
        .when(connected, el => el.child(div().id(`machine-folder-${m ?? "local"}`).flex_none().px(3).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.newFolder(m); }).child(svg("mods/workspace-chrome/folder-plus.svg").size(12))))
        .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(3).py(1).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); newSpaceIn(m, null); }).child(icon("plus", 12))))
        .child(div().size(6).rounded(3).flex_none().bg(connected ? C(t).ok : t.dim))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
    const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().pl(indent(null, nested)).pr(8).gap(7).items_center().rounded(7)
      .text_size(TS.body).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => newSpaceIn(m, null))
      .child(svg("mods/workspace-chrome/plus.svg").size(12)).when(!collapsed, el => el.child("New space there"));
    const body = mine.length || guests.length ? this.foldered(mine, m, t, collapsed, { guests, nested, hidden: hidden || folded, seen })
      : [this.machineLoading(m) ? this.loadingRow(m, t, collapsed) : empty];
    return hidden ? [] : [head, ...(folded ? [] : body)];
  }

  // The rows, under a header per machine once one isn't this computer. A
  // machine a folder here takes in shows in that folder instead. `seen`
  // collects the spaces in this order (see foldered).
  grouped(t, collapsed, seen = []) {
    const rows = this.ordered(), ps = panes();
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name)])].sort();
    const guests = remote.map((m) => {
      const mine = rows.filter((r) => r.w.machine === m);
      return { m, rows: mine, folder: machineFolder(m, mine, ps) };
    });
    const housed = guests.filter((g) => g.folder);
    const loose = guests.filter((g) => !g.folder);
    const local = rows.filter((r) => !r.w.machine);
    if (!loose.length) {
      return this.machineLoading(null) && !local.length && !housed.length ? [this.loadingRow(null, t, collapsed)] : this.foldered(local, null, t, collapsed, { guests: housed, seen });
    }
    return [
      ...this.machineSection(null, local, t, collapsed, { guests: housed, seen }),
      ...loose.flatMap((g) => this.machineSection(g.m, g.rows, t, collapsed, { seen })),
    ];
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. `housed`: its folder already says which repo a worktree is of.
  gitTail(g, housed, name, t) {
    const raw = g.branch ?? "detached";
    const emoji = EMOJI.exec(name)?.[0] ?? "";
    const names = [name.toLowerCase(), name.slice(emoji.length).trim().toLowerCase()];
    const same = (a) => names.includes(a.toLowerCase());
    const branch = same(raw) || (g.main && same(worktreeName(raw))) || raw === "master" || raw === "main" ? "" : raw;
    const repo = housed || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex().flex_auto().min_w(where ? SIDE_MIN : 0).gap(5).justify_end().items_center().text_size(TS.meta + 0.5).text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip(where).child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  // A folder made of several repos doesn't say which one a worktree is of, so there the repo stays.
  housed(w, g, folder) { return Boolean(g?.main) && reposOf(folders(w.machine ?? null).list.find((f) => f.id === folder)).length === 1; }

  // A worktree with several spaces open. A click folds them away.
  treeHead(k, own, title, shut, t) {
    const { w, g, folder, nested } = own[0], status = URGENT.find((s) => own.some((r) => r.w.status === s));
    const menu = () => this.rowMenu(w, g, { folder, heading: true }), over = `tree:${k}`;
    return h_flex().relative().id(over).h(rowHeight({})).flex_none().pl(indent(folder, nested)).pr(8).gap(9).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(`${g.branch ?? "detached"} · ${g.top.replace(home(), "~")}`)
      .on_click((_e, cx) => { this.foldTree(k, !shut); cx.notify(); })
      .on_mouse_down("right", menu)
      .on_hover((h, cx) => { if (h) this.hovered = over; else if (this.hovered === over) this.hovered = null; cx.notify(); })
      .on_mouse_move((_e, cx) => { if (this.pressed !== null && (this.over !== null || this.overFolder !== null)) { this.over = null; this.overFolder = null; cx.notify(); } })
      // A space dropped on it goes into its folder; past here the list would take it out of every folder.
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed === null) return;
        this.drop(this.pressed, folder);
        this.pressed = null; this.over = null; this.overFolder = null;
        cx.notify();
      })
      .child(h_flex().w(15).flex_none().items_center().justify_center().child(svg("mods/workspace-chrome/branch.svg").size(13).text_color(t.dim)))
      .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.muted).child(title))
      .child(this.gitTail(g, this.housed(w, g, folder), title, t))
      .when(shut && Boolean(status), (el) => el.child(statusMark(t, status)))
      .child(svg(`mods/workspace-chrome/chevron-${shut ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim))
      .when(this.hovered === over, (el) => el.child(div().absolute().right(6).top((rowHeight({}) - 20) / 2).rounded(5).bg(t.raised)
        .child(this.more(t, `more-${over}`, "New space here, team, delete", menu))));
  }

  row({ w, i, g, title, folder, nested }, t) {
    const on = w.active;
    const name = title ? nameUnder(title, spaceName(w.name)) : spaceName(w.name), emoji = EMOJI.exec(name)?.[0];
    const color = (shared("space.colors") ?? {})[w.id];
    const fill = /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : t[color] ?? t.ansi6;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .pl(indent(folder, nested) + (title ? STEP : 0))
      .pr(8)
      .h(rowHeight({ title }))
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(g?.main), (el) => el.tooltip(`${g.branch ?? "detached"} · ${g.top.replace(home(), "~")}`))
      .when(this.pressed === i && this.over !== i, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === i && this.pressed !== i, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressed < i, line => line.bottom(0))
          .when(this.pressed > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = i;
        this.over = i;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces()[this.pressed];
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? i : null;
        if (this.pressed !== null && (this.over !== over || this.overFolder !== null)) {
          this.over = over;
          this.overFolder = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        // Dropped on a space: it goes to that place, and into that space's folder.
        if (from !== null && over === i && from !== i) { if (this.drop(from, folder)) run("space.move", { id: spaces()[from].id, index: i + 1 }); }
        else if (from === i) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.rowMenu(w, g, { folder }))
      .on_hover((h, cx) => { if (h) this.hovered = w.id; else if (this.hovered === w.id) this.hovered = null; cx.notify(); })
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .child(h_flex().w(15).flex_none().items_center().justify_center()
            .child(emoji ? div().text_size(TS.item).child(emoji) : g?.main && !title ? svg("mods/workspace-chrome/branch.svg").size(13).text_color(t.dim) : div().size(9).rounded(3).bg(fill)))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(on ? t.foreground : t.muted).child(emoji ? name.slice(emoji.length).trimStart() : name))
          // Under a worktree's heading, that one has the repo, branch and counts.
          .child(g && !title ? this.gitTail(g, this.housed(w, g, folder), name, t) : div().flex_1()),
      )
      // Over the row's end instead of in it, so rows look like Herdr's until hovered and nothing shifts then.
      .when(this.hovered === w.id, (el) => el.child(div().absolute().right(6).top((rowHeight({ title }) - 20) / 2).rounded(5).bg(t.raised)
        .child(this.more(t, `more-${w.id}`, "Worktree, team and space actions", () => this.rowMenu(w, g, { folder })))));
  }

  // The row menu (⋯ and right-click): worktree and team actions for git spaces, then Herdr's own space menu.
  // Worktree dialogs belong to the "worktrees" mod and teams to "team-launch" (props contracts, no shared code).
  // A worktree's heading has only the worktree's.
  rowMenu(w, g, { folder = null, heading = false } = {}) {
    let root = null, on = null;
    try { const [o, common] = JSON.parse(g?.repo ?? "[]"); on = o; if (common?.endsWith("/.git")) root = common.slice(0, -5); } catch {}
    const items = (root ? 3 : 0) + (heading ? 0 : w.machine ? 2 : 3);
    openOverlay({ mod: "space-folders", kind: "popup", width: 220, height: 12 + items * 33 + (heading ? 0 : 9),
      props: { spaceMenu: w.id, folder, heading, root, on, linked: Boolean(g?.linked), top: g?.top ?? null, remote: Boolean(w.machine) } });
  }

  spaceMenuView(t) {
    const { spaceMenu: id, folder, heading, root, on, linked, top, remote, overlay } = this.spaceMenu;
    const wt = (props, size = {}) => openOverlay({ mod: WORKTREES_MOD, kind: "dialog", width: 480, ...size, props: { ...props, root, on } });
    const item = (key, icon, label, action, danger) => h_flex().id(key).h(32).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .text_color(danger ? C(t).status.blocked : t.foreground).hover((s) => s.bg(t.hover)).on_click(() => { closeOverlay(overlay); action(); })
      .child(div().w(14).flex_none().flex().justify_center().child(svg(icon.includes("/") ? icon : `mods/workspace-chrome/${icon}.svg`).size(13).text_color(danger ? C(t).status.blocked : t.muted)))
      .child(div().flex_1().child(label));
    const team = () => openOverlay({ mod: "team-launch", kind: "dialog", width: 560, height: 228, props: { repo: linked && top ? top : root } });
    const rows = !root ? [] : linked
      ? [item("sm-here", "plus", "New space here", () => newSpace({ machine: on, into: folders(on).list.find((f) => f.id === folder), folder: top })),
         item("sm-team", "mods/space-folders/team.svg", "Start an agent team…", team),
         item("sm-del", "x", "Delete this worktree…", () => wt({ wt: "remove", path: top }), true)]
      : [item("sm-new", "plus", "New worktree…", () => wt({ wt: "new" })),
         item("sm-team", "mods/space-folders/team.svg", "Start an agent team…", team),
         item("sm-clean", "archive", "Clean up worktrees…", () => wt({ wt: "clean" }, { height: 420 }))];
    // Herdr's own space actions, same look as ours (its menu mod would draw a different one).
    const menu = v_flex().id("space-menu").size_full().p(5).gap(1).bg(t.popover).text_size(TS.item).children(rows);
    if (heading) return menu;
    return menu
      .when(rows.length > 0, (el) => el.child(div().mx(6).my(3).h(1).bg(t.border)))
      .when(!remote, (el) => el.child(item("sm-resume", "ranch/icons/history.svg", "Resume a conversation…", () => openBar({ resume: { space: id } }))))
      .child(item("sm-rename", "square-pen", "Rename", () => run("space.rename", { id })))
      .child(item("sm-close", "x", "Close", () => run("space.close", { id })));
  }

  compact({ w, i }, t) {
    return h_flex()
      .id(`space-${w.id}`)
      .h(26)
      .flex_none()
      .justify_center()
      .gap(4)
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(statusMark(t, w.status));
  }

  render() {
    const t = theme();
    if (this.folderMenu) return this.folderMenuView(t);
    if (this.spaceMenu) return this.spaceMenuView(t);
    if (this.editing) return this.editView(t);
    const collapsed = narrow();
    const palette = MARKS;
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    // While a space in a folder is dragged, a place to drop it out of the folder.
    const dragged = this.pressed !== null ? spaces()[this.pressed] : null;
    const leaving = Boolean(dragged && folderOf(dragged, folders(dragged.machine ?? null), panes()));
    const button = (id, icon, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(svg(`mods/workspace-chrome/${icon}.svg`).size(14));
    const seen = [], rows = this.grouped(t, collapsed, seen);
    this.seen = seen;
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(TS.item)
      .child(h_flex().h(31).pl(15).pr(8).items_center().justify_between().text_size(TS.body).text_color(t.dim)
        .when(!collapsed, el => el.child(div().text_size(11).font_semibold().child("Folders")))
        .child(h_flex().gap(2)
          .when(!collapsed, el => el.child(button("folder-new", "folder-plus", () => this.newFolder(null)).tooltip("New folder")))
          .when(!collapsed, el => el.child(button("space-new", "plus", () => openBar({ newSpace: true })).tooltip("New space: pick a folder or paste a path")))
          // The narrow rail: one button, the way back to the full sidebar.
          .when(collapsed, el => el.child(div().id("rail-expand").size(26).flex_none().flex().items_center().justify_center().rounded(6)
            .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Show the full sidebar").on_click(() => toggleSidebar()).child(icon("panel-left", 14))))))
      .child(v_flex().flex_1().min_h(0).px(8).pb(14).overflow_y_scrollbar().mode("always")
        // Released anywhere but on a space or a folder: out of its folder.
        .on_mouse_up("left", (_e, cx) => {
          if (this.pressed !== null) this.drop(this.pressed, null);
          this.pressed = null; this.over = null; this.overFolder = null; this.moving = null; this.overMove = null;
          cx.notify();
        })
        .children(rows)
        .when(leaving && !collapsed, el => el.child(div().id("folder-out").mt(6).h(34).flex_none().flex().items_center().justify_center()
          .rounded(8).border_1().border_dashed().border_color(this.overFolder === "out" ? t.accent : t.border)
          .text_size(TS.body).text_color(this.overFolder === "out" ? t.foreground : t.dim)
          .on_mouse_move((_e, cx) => { if (this.overFolder !== "out") { this.overFolder = "out"; this.over = null; cx.notify(); } })
          .child("Drop here to take it out of its folder"))));
  }
}
