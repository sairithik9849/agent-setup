// Command bar: one box that reaches everything in the ranch (Arc's ⌘T / Raycast style).
//   Type to filter agents, folders, spaces, actions and views; ↑/↓ to move, Enter to run, Esc to close.
//   "New agent…" (or Enter on a folder, or its + in the sidebar) continues in the same box: pick the folder, a new
//   space there or one it has, then the agent; what is typed becomes its first message. Backspace on an empty box
//   goes back a step.
//   The sidebar's + ({ newSpace }) picks where a new space starts: a folder, or a pasted path. Both that and a
//   folder's + can start it in a new worktree instead: the repo here, then the worktrees mod's own dialog. A folder's
//   + also resumes a conversation or starts a team there: everything that starts something in a folder is behind it.
//   "Resume a conversation…" lists the past Claude Code / Codex conversations started in a space's or folder's
//   path (sessions.py) and resumes the picked one in a new tab there (claude --resume / codex resume).
// The right side explains the highlighted row, so nothing here needs to be memorized.
// Opened with ⌘K (keys.json: "mod.open:command-bar").
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, spaces, panes, focused, run, exec, theme, props, closeOverlay, openOverlay, shared, setShared, notify, knownAgents, home, appHome } from "herdr";
import { TS, C, icon, statusMark, spaceName, openPage } from "./ui.js";
import { agentName } from "./agentname.js";
import { loadFolders, folderOf, place, reposOf, lastPart, isPlainPath, newSpace } from "./folders.js";
import { providerOf, accountsInfo, activeName, openAccounts, syncAccounts } from "./accounts.js";

// What "New agent" can start: the agents Herdr knows are installed on this computer (the same list, icons and
// commands as Herdr's own "+" menu), then a plain terminal.
const KNOWN = "new-menu.agents";
const SHELL = { key: "shell", name: "Terminal", icon: "icons/shell.svg", tint: true, run: null, about: "A plain shell, no agent." };
const GROUPS = ["Needs you", "Agents", "Folders", "Spaces", "Actions", "Views"];
const ROWS = 11;
const PROVIDER = { claude: "Claude Code", codex: "Codex" };
const expand = (p) => p?.replace(/^~(?=\/|$)/, home()) ?? null;
// A path as pasted: from Finder (quoted) or a shell (its spaces escaped).
const pasted = (s) => (s ?? "").trim().replace(/^(['"])(.*)\1$/, "$2").replace(/\\ /g, " ");
// "5m ago", "3h ago", "2d ago", else the date.
const ago = (ms) => { const s = (Date.now() - ms) / 1000;
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : s < 14 * 86400 ? `${Math.round(s / 86400)}d ago` : new Date(ms).toLocaleDateString(); };

export default class CommandBar extends View {
  init(_p, cx) {
    this.overlay = props()?.overlay;
    this.step = props()?.step ?? null; // null: search everything · { folder?: folder|"here", space?: id|null (a new one), repo? } : New agent · { newSpace } · { resume } : Resume
    this.sessions = null; // the resume step's list (null while it loads)
    this.at = 0;
    this.folders = shared("space-folders")?.[""] ?? { list: [], of: {} };
    this.missing = null; // a path that turned out not to be a folder
    this.last = localStorage.getItem("kind") ?? "claude";
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.box();
    cx.timer.after(300, () => this.input.focus());
    if (this.step?.resume?.dirs?.length) this.loadSessions(cx);
    // Opened on a space (the sidebar's "Resume a conversation…"): resolved once the folders are known.
    const ask = this.step?.resume && !this.step.resume.dirs ? this.step.resume : null;
    if (ask) this.step = { resume: { name: spaceName(spaces().find((x) => x.id === ask.space)?.name), dirs: [] } };
    cx.spawn(async (cx) => {
      this.folders = await loadFolders();
      if (ask) this.resumeStep(ask, cx, { otherwise: () => { this.nowhere(); this.close(); } });
      cx.notify();
    });
    // Accounts: Claude Code and Codex start on the active one (see the Accounts dialog).
    this.acct = null;
    this.acctLoad = accountsInfo("command-bar").then((d) => { this.acct = d; }).catch(() => { this.acct = {}; });
    cx.spawn(async (cx) => { await this.acctLoad; cx.notify(); });
    // Installed agents: what Herdr last reported at once, then a fresh check.
    this.known = shared(KNOWN)?.[""] ?? [];
    cx.spawn(async (cx) => {
      try { this.known = await knownAgents({}); setShared(KNOWN, { ...shared(KNOWN), "": this.known }); } catch {}
      cx.notify();
    });
  }

  // An empty box for this step: an input's placeholder can only be set when it is made.
  box() {
    this.q = ""; this.shown = null;
    this.input = InputState.new({ placeholder: this.hint() });
    this.input.on("change", (_e, cx) => { this.q = this.input.value(); this.at = 0; this.shown = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.enter(cx));
    this.input.focus();
  }
  hint() {
    return !this.step ? "Search agents, folders, actions, views…" : this.step.resume ? "Resume which conversation? (type to filter)"
      : this.step.resumeWhere ? "Resume — conversations from which folder?"
      : this.step.worktree ? "A worktree of which repo? (or paste its path)" : this.step.newSpace ? "Pick a folder, or paste a path"
      : this.step.folder == null ? "New agent — which folder?"
      : this.needsSpace() ? "A new space, or one it has?"
      : this.needsRepo() ? `Which folder of ${this.step.folder.name}? (type to filter)` : "What should it do? (optional) — pick the agent";
  }
  // The places a sidebar folder is made of (its start folder, then the plain paths it collects), from the live
  // folder list when it has loaded, else from what the bar was opened with.
  repos(f) {
    if (!f || f === "here") return [];
    return reposOf((this.folders.list ?? []).find((x) => x.id === f.id) ?? f);
  }
  spacesIn(f) { const ps = panes(); return spaces().filter((s) => !s.machine && folderOf(s, this.folders, ps) === f.id); }
  // A folder that has spaces, and neither one of them nor a new one picked yet.
  needsSpace(step = this.step) { return step?.folder != null && step.folder !== "here" && step.space === undefined && this.spacesIn(step.folder).length > 0; }
  // A new space in a folder of several places, and none picked yet: the step in between asks which.
  needsRepo(step = this.step) { return step?.folder != null && !step.space && step.repo == null && this.repos(step.folder).length > 1; }
  close() { closeOverlay(this.overlay); }
  setStep(step, cx) {
    this.step = step; this.at = 0;
    this.box();
    if (step?.resume) this.loadSessions(cx);
    cx.notify();
  }
  // One step back: from Resume to where it was opened from, from the agent to the folder, from the folder to search.
  back(cx) {
    const s = this.step;
    if (s?.resumeWhere) { this.setStep(null, cx); return; }
    if (s?.resume) { if (s.back !== undefined) this.setStep(s.back, cx); else if (props()?.step) this.close(); else this.setStep(null, cx); return; }
    if (s?.worktree) { this.setStep({ newSpace: true }, cx); return; }
    if (s?.newSpace) { this.close(); return; }
    if (s?.repo != null) { this.setStep({ folder: s.folder, space: s.space }, cx); return; } // back to "which folder of it"
    if (s?.space !== undefined) { this.setStep({ folder: s.folder }, cx); return; } // back to "new or existing"
    this.setStep(s?.folder != null && !props()?.step ? {} : null, cx);
  }

  // ---------- starting an agent ----------
  kinds() {
    const list = [...(this.known ?? []).filter((a) => a.installed && a.agent !== false), SHELL];
    return list.sort((a, b) => (b.key === this.last) - (a.key === this.last));
  }
  kindIcon(t, kd, size = 14) { return kd.tint ? svg(kd.icon).size(size).flex_none().text_color(t.foreground) : image(kd.icon).size(size).flex_none(); }

  // space: a new tab in that one (null: a new space). repo: the place picked in a folder of several (null: its first).
  start(folder, kind, task, cx, { space = null, repo = null } = {}) {
    const again = (cx) => this.start(folder, kind, task, cx, { space, repo });
    // The account list is read when the bar opens; a start before it arrived waits for it (never the wrong login).
    const pv = kind.run ? providerOf(kind) : null;
    if (pv && !this.acct) { cx.spawn(async (cx) => { await this.acctLoad; again(cx); }); return; }
    const env = pv ? this.acct?.[pv]?.env ?? [] : [];
    // An added account: bring its setup (trusted folders, MCP servers) up to date first, then start.
    if (env.length && !this.synced) { cx.spawn(async (cx) => { await syncAccounts(pv); this.synced = true; again(cx); }); return; }
    const argv = kind.run ? [...env, ...kind.run] : undefined, t = task.trim() || undefined;
    const name = t ? t.slice(0, 28) : kind.run ? kind.name : undefined;
    localStorage.setItem("kind", kind.key);
    this.close();
    if (folder === "here" || space) run("tab.new", { ...(space ? { space } : {}), ...(argv ? { argv, task: t } : {}), ...(name ? { name } : {}) });
    else newSpace({ into: folder, ...(repo ? { folder: repo } : {}), ...(argv ? { argv, task: t } : {}) });
  }
  // A new space in a pasted path. Looked at first: Herdr would only say it isn't there once the bar has gone.
  startAt(path, cx) {
    cx.spawn(async (cx) => {
      if ((await exec("test", ["-d", expand(path)]).catch(() => null))?.code !== 0) { this.missing = path; cx.notify(); return; }
      this.close();
      newSpace({ folder: path });
    });
  }

  // The New worktree dialog (branch, base or PR, agent) for the repo `dir` is in; it opens the space when it's done.
  newWorktree(dir) {
    this.close();
    openOverlay({ mod: "worktrees", kind: "dialog", width: 480, props: { wt: "new", root: expand(dir) } });
  }
  worktreeRow(t, group, dir, hint = "") {
    return { group, name: "New space in a new worktree", hint, mark: icon("git-branch", 14, t.muted), verb: "Next", desc: `A new space on its own branch, in its own copy of ${lastPart(dir)}. Name the branch and pick an agent next.`, run: () => this.newWorktree(dir) };
  }

  // The New team dialog; without props, for the repo in front.
  newTeam(props = {}) {
    this.close();
    openOverlay({ mod: "team-launch", kind: "dialog", width: 560, height: 228, props });
  }
  teamRow(t, f, props = {}) {
    return { group: "Or", name: "Start an agent team…", hint: "", mark: icon("users", 14, t.muted), verb: "Next", desc: `A lead plus helpers on one task in ${props.repo ? lastPart(props.repo) : f.name}.`, run: () => this.newTeam({ folder: f.id, ...props }) };
  }
  // where: what resumeStep takes. name: how to call it.
  resumeRow(t, where, name) {
    return { group: "Or", name: "Resume a past conversation…", hint: "", mark: icon("history", 14, t.muted), verb: "Continue", keep: true,
      desc: `Pick a Claude Code or Codex conversation started in ${name} before, and continue it in a new tab.`, run: (cx) => this.resumeStep(where, cx, { back: this.step }) };
  }

  // Which login a Claude Code / Codex agent will start on (other agents have one login only).
  accountLine(kd) {
    const pv = kd.run ? providerOf(kd) : null, name = pv ? activeName(this.acct, pv) : null;
    return name ? `\nAccount: ${name}` : "";
  }

  // ---------- resuming a past conversation ----------
  // Where a resume lands, and which folders' conversations to list: a space (its first terminal's folder and the one
  // it was made in), a folder of the sidebar (its main space, else its path), or the space in front.
  resumeTarget(where) {
    const ps = panes(), sp = spaces();
    // A space with no folder known (no terminal folder, not made in one) has nowhere to look: null, like a pathless folder.
    const ofSpace = (s) => { const dirs = [place(s, ps), s.folder].filter(Boolean); return dirs.length ? { space: s.id, name: spaceName(s.name), dirs } : null; };
    if (where === "here" || where == null) { const s = sp.find((x) => x.active); return s && !s.machine ? ofSpace(s) : null; }
    if (where.space) { const s = sp.find((x) => x.id === where.space); return s && !s.machine ? ofSpace(s) : null; }
    const s = sp.find((x) => !x.machine && folderOf(x, this.folders, ps) === where.id);
    const dirs = [...new Set([expand(where.path), ...this.repos(where).map(expand), ...(s ? ofSpace(s)?.dirs ?? [] : [])].filter(Boolean))];
    return dirs.length ? { ...(s ? { space: s.id } : {}), name: where.name, dirs } : null;
  }
  // To the Resume step for `where`, or otherwise() when it has nowhere to look (by default, say so).
  resumeStep(where, cx, { back, otherwise = () => this.nowhere() } = {}) {
    const target = this.resumeTarget(where);
    if (!target) { otherwise(); return; }
    this.setStep({ resume: target, ...(back !== undefined ? { back } : {}) }, cx);
  }
  nowhere() { notify({ title: "Nowhere to resume", body: "Resuming works in a space on this computer, or a folder with a path.", level: "warning" }); }
  loadSessions(cx) {
    const dirs = [...new Set(this.step.resume.dirs ?? [])];
    this.sessions = null;
    const step = this.step;
    cx.spawn(async (cx) => {
      let list = [];
      try { list = JSON.parse((await exec("python3", [`${appHome()}/mods/command-bar/sessions.py`, "list", ...dirs], { timeout: 20000 })).stdout || "[]"); } catch {}
      if (this.step !== step) return; // moved on meanwhile
      this.sessions = Array.isArray(list) ? list : [];
      cx.notify();
    });
  }
  // The target is read once, before any wait: Esc or Backspace during the wait moves the step on, and then nothing resumes.
  resume(s, cx, target = this.step?.resume) {
    const pv = s.provider, later = (cx) => { if (this.step?.resume === target) this.resume(s, cx, target); };
    if (!target) return;
    if (!this.acct) { cx.spawn(async (cx) => { await this.acctLoad; later(cx); }); return; }
    const env = this.acct?.[pv]?.env ?? [];
    if (env.length && !this.synced) { cx.spawn(async (cx) => { await syncAccounts(pv); this.synced = true; later(cx); }); return; }
    // The installed command (with whatever Herdr starts it with), else the plain one.
    const kd = (this.known ?? []).find((k) => k.key === pv && k.run), cmd = kd?.run ?? [pv];
    const argv = [...env, ...cmd, ...(pv === "claude" ? ["--resume", s.id] : ["resume", s.id])];
    // In the folder the conversation ran in: Claude Code looks a session up by its folder.
    const { space, dirs } = target, folder = s.cwd || dirs[0], name = s.title.slice(0, 28);
    this.close();
    if (space) run("tab.new", { space, folder, name, argv });
    else run("space.new", { folder, argv });
  }
  resumeRows(t) {
    const q = this.q.trim().toLowerCase(), { name } = this.step.resume;
    const kindOf = (pv) => (this.known ?? []).find((k) => k.key === pv);
    return (this.sessions ?? []).filter((s) => !q || `${s.title} ${s.first} ${s.last ?? ""} ${s.provider} ${s.sub ?? ""}`.toLowerCase().includes(q)).slice(0, 30)
      .map((s) => { const kd = kindOf(s.provider);
        const open = s.open ? (s.open === "claude-desktop" ? "open in Claude app" : "running") : null;
        return { group: "Past conversations", name: s.title, hint: [open, s.sub, ago(s.at)].filter(Boolean).join(" · "), mark: kd ? this.kindIcon(t, kd) : icon("history", 14, t.muted), verb: "Resume",
          desc: `${PROVIDER[s.provider] ?? s.provider} · last active ${ago(s.at)}${s.sub ? `\nIn ${s.sub}` : ""}`
            + `${open ? `\nStill ${open}: close it there first, or both will write to the same conversation.` : ""}`
            + `\n\nFirst message:\n${s.first}${s.last ? `\n\nLast message:\n${s.last}` : ""}`
            + `\n\nResumes in ${name}, as a new tab${s.sub ? ` (in ${s.sub})` : ""}.${kd ? this.accountLine(kd) : ""}`,
          run: (cx) => this.resume(s, cx) }; });
  }
  emptyText() {
    if (!this.step?.resume) return "Nothing matches.";
    if (this.sessions == null) return "Looking for past conversations…";
    return this.sessions.length ? "Nothing matches." : `No past Claude Code or Codex conversation in ${this.step.resume.name}.`;
  }

  // ---------- rows ----------
  panel(child) { run("layout.show", { id: "panel" }); run("layout.select", { stack: "panel-body", child }); }
  inspector(tab) { setShared("inspector.goto", { tab, n: Date.now() }); this.panel("inspector"); }

  everything(t) {
    const st = C(t).status, out = [];
    const all = agents().filter((a) => !a.address.includes("/"));
    const sp = spaces();
    const where = (a) => spaceName(a.space_name ?? sp.find((s) => s.id === a.space)?.name);
    const rank = { blocked: 0, working: 1, done: 2, idle: 3 };
    for (const a of [...all].sort((x, y) => (rank[x.status] ?? 4) - (rank[y.status] ?? 4))) {
      const blocked = a.status === "blocked";
      out.push({ group: blocked ? "Needs you" : "Agents", name: agentName(a) || a.program?.name || a.address, hint: `${where(a)} · ${blocked ? "needs you" : a.status ?? ""}`,
        mark: statusMark(t, a.status), kw: `${a.program?.name ?? ""} ${where(a)} agent`, verb: "Go",
        desc: blocked ? "This agent is waiting for you: a permission prompt or a question in its terminal." : `Go to this agent's terminal (${a.program?.name ?? "agent"} in ${where(a)}).`,
        run: () => { this.close(); run("pane.focus", { pane: a.pane }); } });
    }
    const ps = panes();
    for (const f of this.folders.list ?? []) {
      const n = sp.filter((s) => !s.machine && folderOf(s, this.folders, ps) === f.id).length;
      out.push({ group: "Folders", name: f.name, hint: n ? `${n} space${n > 1 ? "s" : ""}` : "empty", mark: icon("folder", 14, t.muted), kw: "folder project", verb: "New agent here",
        desc: `Start an agent in ${f.name}: in a new space${n ? ", or one it has" : ""}.`, keep: true,
        run: (cx) => this.setStep({ folder: f }, cx) });
    }
    for (const s of sp) out.push({ group: "Spaces", name: spaceName(s.name), hint: [s.branch, s.machine].filter(Boolean).join(" · "), mark: statusMark(t, s.status ?? "none"), kw: "space", verb: "Go",
      desc: `Switch to this space${s.branch ? ` (branch ${s.branch})` : ""}.`, run: () => { this.close(); run("space.select", { id: s.id }); } });

    const act = (name, ic, desc, fn, extra = {}) => out.push({ group: "Actions", name, mark: icon(ic, 14, t.muted), desc, verb: "Run", kw: "", ...extra, run: fn });
    act("New agent…", "plus", "Pick a folder and an agent (any agent installed here, or a plain terminal). What you type becomes its first message.", (cx) => this.setStep({}, cx), { keep: true, verb: "Continue", kw: "start launch claude codex grok cursor", hint: "" });
    act("Resume a conversation…", "history", "Pick a past Claude Code or Codex conversation started in this space's folder (or a folder you pick) and continue it in a new tab.", (cx) => this.resumeStep("here", cx, { otherwise: () => this.setStep({ resumeWhere: true }, cx) }), { keep: true, verb: "Continue", kw: "resume continue history past session conversation claude codex", hint: "" });
    act("Restore agents…", "history", "After a restart: the conversations that were running before, to resume in their own tabs. Also where to choose Ask / Automatically / Off.", () => { this.close(); openOverlay({ mod: "agent-restore", kind: "dialog", width: 560, height: 440, props: { dialog: true } }); }, { kw: "restore resume restart reboot recover lost agents" });
    act("New team…", "users", "A lead plus helpers on one task: maker-checker, leader-workers, arena, research-build.", () => this.newTeam(), { hint: "⌃⌘N", kw: "lead maker checker arena" });
    act("New worktree…", "git-branch", "A separate copy of this repo on its own branch, as a new space.", () => {
      const dir = focused()?.cwd;
      if (dir) this.newWorktree(dir);
      else { this.close(); notify({ title: "Not in a git repository", body: "Focus a terminal inside a repo, then try again.", level: "warning" }); }
    }, { kw: "branch isolate" });
    act("Add machine…", "plus", "Connect another computer (over SSH) so its spaces and agents show up here.", () => { this.close(); run("mod.open", { name: "machine-add" }); }, { kw: "remote ssh server computer" });
    act("Accounts…", "circle-user", "Claude Code and Codex logins: add another subscription, and switch to it when one runs out of quota.", () => { this.close(); openAccounts(); }, { kw: "account login subscription quota switch claude codex sign in" });
    act("New space", "plus", "A new space on this computer.", () => { this.close(); run("space.new"); }, { hint: "⌘N" });
    act("New terminal tab", "plus", "A plain shell in a new tab of this space.", () => { this.close(); run("tab.new"); }, { hint: "⌘T", kw: "shell" });
    const fa = all.find((a) => a.focused) ?? all.find((a) => a.address === focused()?.agent);
    if (fa && /claude/i.test(fa.program?.name ?? "")) act("Compact this agent's context", "fold-vertical", `Sends /compact to ${agentName(fa) || "the focused agent"}.`, () => { this.close(); exec("hc", ["send", fa.address, "/compact"]).catch(() => null); }, { kw: "context shrink" });
    act("Split right", "plus", "A new terminal beside this one.", () => { this.close(); run("pane.split", { direction: "right" }); }, { hint: "⌘D" });
    act("Toggle sidebar", "chevrons-left-right", "Show or hide the left sidebar.", () => { this.close(); run("layout.toggle", { id: "sidebar" }); }, { hint: "⌘B" });
    act("Toggle details panel", "chevrons-left-right", "Show or hide the right panel (Inspector, Changes, PRs, Files).", () => { this.close(); run("layout.toggle", { id: "panel" }); }, { hint: "⌃⌘G", kw: "right inspector" });

    const view = (name, ic, desc, fn, extra = {}) => out.push({ group: "Views", name, mark: icon(ic, 14, t.muted), desc, verb: "Open", kw: "", ...extra, run: () => { this.close(); fn(); } });
    view("Team Map", "users", "Timeline of the focused agent's team: who did what, and the messages between them.", () => openPage("team"), { hint: "⌃⌘T", kw: "timeline members" });
    view("Inspector: Overview", "gauge", "What the focused agent is doing, what needs you, context, cache and spend.", () => this.inspector("overview"), { kw: "context cost cache health" });
    view("Inspector: Trace", "clock", "The focused agent's turns: time split, waterfall of LLM calls and tools, cost per call.", () => this.inspector("trace"), { kw: "waterfall turns cost" });
    view("Inspector: Capabilities", "plug", "Skills, MCP servers and tools the focused agent has and used.", () => this.inspector("capabilities"), { kw: "skills mcp tools" });
    view("Inspector: Config", "settings", "Model and mode, memory files, hooks.", () => this.inspector("config"), { kw: "hooks memory claude.md" });
    view("Changes", "git-branch", "Uncommitted changes in this space, with diffs and commit.", () => this.panel("changes"), { kw: "diff commit git" });
    view("Git graph", "git-branch", "Branches and commits of this repo.", () => this.panel("git"), { kw: "branches commits log" });
    view("Pull requests", "git-pull-request", "Your PRs, review requests and CI status.", () => this.panel("prs"), { kw: "pr review ci github" });
    view("Files", "file", "Browse and preview files in this space's folder.", () => this.panel("files"), { kw: "browse tree" });
    view("Resource Manager", "database", "Worktrees, disk space, and cleaning up merged or stale ones.", () => openOverlay({ mod: "worktrees", kind: "window", key: "worktree-resources", width: 560, height: 680, props: { view: "window" } }), { kw: "worktrees clean disk" });
    view("Accounts", "circle-user", "Which Claude Code and Codex login new agents start on; add, switch or remove one.", () => openAccounts(), { kw: "account login subscription quota switch" });
    view("Settings", "settings", "Theme, font size, keys.", () => run("app.settings"), { hint: "⌘,", kw: "theme font" });
    view("Keybinds", "info", "Every key and what it does.", () => run("app.help"), { hint: "⌘/", kw: "keys shortcuts help" });
    view("Herdr command palette", "search", "Herdr's own list of every app command.", () => run("app.palette"), { hint: "⌘⇧P", kw: "commands" });
    return out;
  }

  // Where a new space can start: a path in the box, else each folder's places and the way to paste one.
  whereRows(t, q) {
    const tree = Boolean(this.step.worktree); // for a new worktree: the repo it is of
    const path = pasted(this.q), mark = () => icon("folder", 14, t.muted); // an element is drawn once: one per row
    if (isPlainPath(path) && tree) return [this.worktreeRow(t, "Path", path)];
    if (isPlainPath(path)) {
      const gone = this.missing === path;
      return [{ group: "Path", name: path, hint: gone ? "no such folder" : "", mark: mark(), verb: "Start", desc: gone ? "There is no folder at this path. Check it and press Enter again." : "A new space that starts here.", run: (cx) => this.startAt(path, cx) }];
    }
    const places = (this.folders.list ?? []).flatMap((f) => { const all = this.repos(f);
      return (all.length ? all : tree ? [] : [null]).map((p) => ({ group: "Folders", name: all.length > 1 ? `${f.name} · ${lastPart(p)}` : f.name, hint: p ?? "", mark: mark(), verb: "Start",
        ...(tree ? { verb: "Next", desc: `A new worktree of ${p}. Name the branch and pick an agent next.`, run: () => this.newWorktree(p) } : { desc: `A new space in ${f.name}${p ? `, starting in ${p}` : ""}.`, run: () => { this.close(); newSpace({ into: f, ...(p ? { folder: p } : {}) }); } }) })); });
    return [...places.filter((r) => !q || `${r.name} ${r.hint}`.toLowerCase().includes(q)),
      ...(tree ? [] : [{ group: "In a new worktree", name: "New space in a new worktree", hint: "", mark: icon("git-branch", 14, t.muted), verb: "Next", keep: true,
        desc: "A new space on its own branch, in its own copy of a repo, so it can't get in the way of your other work. Pick the repo next.", run: (cx) => this.setStep({ newSpace: true, worktree: true }, cx) }]),
      { group: "Somewhere else", name: "Paste a path…", hint: "⌘V", mark: icon("copy", 14, t.muted), verb: "Paste", keep: true, desc: "Start in any other folder: paste or type its path in the box above, then press Enter.",
        run: (cx) => { const clip = pasted(cx.read_from_clipboard()); this.q = isPlainPath(clip) ? clip : "~/"; this.at = 0; this.input.set_value(this.q); this.input.focus(); cx.notify(); } }];
  }

  rows(t) {
    const q = this.q.trim().toLowerCase();
    if (this.step?.newSpace) return this.whereRows(t, q);
    if (this.step?.resume) return this.resumeRows(t);
    if (this.step?.resumeWhere) {
      const ps = panes();
      const list = [...spaces().filter((x) => !x.machine).map((x) => ({ name: spaceName(x.name), hint: place(x, ps) ?? "", mark: icon("layers", 14, t.muted), where: { space: x.id } })),
        ...(this.folders.list ?? []).filter((f) => f.path || spaces().some((x) => !x.machine && folderOf(x, this.folders, ps) === f.id))
          .map((f) => ({ name: f.name, hint: f.path ?? "", mark: icon("folder", 14, t.muted), where: f }))];
      return list.filter((r) => !q || `${r.name} ${r.hint}`.toLowerCase().includes(q)).map((r) => ({ group: "Where", ...r, verb: "Next", keep: true,
        desc: `Past conversations started in ${r.name}${r.hint ? ` (${r.hint})` : ""} or in folders under it.`, run: (cx) => this.resumeStep(r.where, cx, { back: this.step }) }));
    }
    if (this.step) {
      if (this.step.folder == null) {
        const list = [{ name: "This space", hint: spaceName(spaces().find((s) => s.active)?.name), mark: icon("corner-down-right", 14, t.muted), desc: "A new tab in the space you're in now.", verb: "Next", keep: true, run: (cx) => this.setStep({ folder: "here" }, cx) },
          ...(this.folders.list ?? []).map((f) => { const n = reposOf(f).length;
            return { name: f.name, hint: n > 1 ? `${n} folders` : f.path ?? "", mark: icon("folder", 14, t.muted), desc: `In ${f.name}: a new space, or one it has.`, verb: "Next", keep: true, run: (cx) => this.setStep({ folder: f }, cx) }; })];
        return list.filter((r) => !q || r.name.toLowerCase().includes(q)).map((r) => ({ group: "Where", ...r }));
      }
      const f = this.step.folder;
      if (this.needsSpace()) {
        const places = this.repos(f), next = (space) => (cx) => this.setStep({ folder: f, space }, cx);
        return [{ group: `Where in ${f.name}`, name: "New space", hint: places.length > 1 ? `${places.length} folders` : places[0] ?? "", mark: icon("plus", 14, t.muted), verb: "Next", keep: true, desc: `A new space in ${f.name}.`, run: next(null) },
          ...places.map((p) => this.worktreeRow(t, `Where in ${f.name}`, p, places.length > 1 ? lastPart(p) : "")),
          this.resumeRow(t, f, f.name), this.teamRow(t, f),
          ...this.spacesIn(f).map((s) => ({ group: "Its spaces", name: spaceName(s.name), hint: s.branch ?? "", mark: statusMark(t, s.status ?? "none"), verb: "Next", keep: true, desc: "A new tab in this space.", run: next(s.id) }))]
          .filter((r) => !q || `${r.name} ${r.hint}`.toLowerCase().includes(q));
      }
      if (this.needsRepo()) {
        return [...this.repos(f).filter((p) => !q || p.toLowerCase().includes(q)).map((p) => ({ group: `Where in ${f.name}`, name: lastPart(p) || p, hint: "", mark: icon("folder", 14, t.muted), verb: "Next", keep: true,
          desc: `A new space in ${p}.`, run: (cx) => this.setStep({ ...this.step, repo: p }, cx) })),
          // The first step of a folder with no spaces; after "New space" they were on the step before.
          ...(this.step.space === undefined ? [this.resumeRow(t, f, f.name), this.teamRow(t, f)].filter((r) => !q || r.name.toLowerCase().includes(q)) : [])];
      }
      const { space = null, repo = null } = this.step, old = f === "here" ? "this space" : space ? spaceName(spaces().find((s) => s.id === space)?.name) : null;
      const first = f !== "here" && this.step.space === undefined;
      const whereName = old ?? (repo ? `${lastPart(repo)} (${f.name})` : f.name);
      // Typing here is the task, not a filter. The agent used last time comes first.
      return [...this.kinds().map((kd) => ({ group: "Agent", name: kd.name, hint: kd.key === this.last ? "used last time" : "", mark: this.kindIcon(t, kd),
        desc: `${kd.about ?? `Runs ${kd.run.join(" ")}.`}\nStarts in ${whereName}, as a new ${old ? "tab" : "space"}.${this.accountLine(kd)}${kd.run && this.q.trim() ? `\n\nFirst message:\n${this.q.trim()}` : ""}`, verb: "Start", run: (cx) => this.start(f, kd, kd.run ? this.q : "", cx, { space, repo }) })),
        // A folder with no spaces skips the "where in it" step, which has the worktree and team rows.
        ...(first && (repo ?? this.repos(f)[0]) ? [this.worktreeRow(t, "Or", repo ?? this.repos(f)[0])] : []),
        this.resumeRow(t, space ? { space } : f, whereName),
        // What is typed here is the task, so it goes along.
        ...(first ? [this.teamRow(t, f, { ...(repo ? { repo: expand(repo) } : {}), ...(this.q.trim() ? { prefill: { task: this.q.trim() } } : {}) })] : [])];
    }
    const all = this.everything(t);
    if (!q) {
      const pick = (n) => all.find((r) => r.name === n);
      return [...all.filter((r) => r.group === "Needs you"), ...all.filter((r) => r.group === "Agents").slice(0, 5),
        ...["New agent…", "Changes", "Pull requests"].map(pick).filter(Boolean).map((r) => ({ ...r, group: "Suggested" }))].slice(0, ROWS);
    }
    const words = q.split(/\s+/);
    // Every word must appear somewhere; a match in the name beats one in the keywords, a name that starts with
    // what was typed beats both. The best group comes first, each group keeps its matches together.
    const score = (r) => { const n = r.name.toLowerCase(), hay = `${n} ${r.kw ?? ""} ${r.group} ${r.hint ?? ""}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return -1;
      return n.startsWith(q) ? 4 : n.includes(q) ? 3 : words.every((w) => n.includes(w)) ? 2 : 1; };
    const hits = all.map((r) => ({ r, s: score(r) })).filter((x) => x.s >= 0);
    const best = {};
    for (const x of hits) best[x.r.group] = Math.max(best[x.r.group] ?? 0, x.s);
    return hits.sort((a, b) => best[b.r.group] - best[a.r.group] || GROUPS.indexOf(a.r.group) - GROUPS.indexOf(b.r.group) || b.s - a.s).map((x) => x.r).slice(0, ROWS);
  }

  enter(cx) {
    const r = this.rows(theme())[this.at];
    if (r) r.run(cx);
  }

  render() {
    const t = theme();
    const rows = this.rows(t);
    this.at = Math.max(0, Math.min(this.at, rows.length - 1));
    const sel = rows[this.at];
    const chip = (text, on) => div().flex_none().h(24).px(8).flex().items_center().rounded(6).text_size(TS.body).text_color(t.foreground)
      .when(on, (e) => e.bg(t.selected)).when(!on, (e) => e.border_1().border_color(t.border)).child(text);
    const list = [];
    let last = null, top = 0;
    rows.forEach((r, i) => {
      if (r.group !== last) { list.push(div().flex_none().px(10).pt(i ? 8 : 4).pb(3).text_size(11).font_semibold().text_color(r.group === "Needs you" ? C(t).status.blocked : t.dim).child(r.group)); last = r.group; }
      if (i === this.at) top = i ? list.length : 0; // the first row brings its heading along
      list.push(h_flex().id(`cb-${i}`).h(32).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer()
        .when(i === this.at, (e) => e.bg(t.selected)).hover((e) => e.bg(i === this.at ? t.selected : t.hover))
        .on_click((_e, cx) => { this.at = i; r.run(cx); })
        .child(div().w(16).flex_none().flex().justify_center().child(r.mark))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.name))
        .when(Boolean(r.hint), (e) => e.child(div().flex_none().max_w(170).truncate().text_size(11).text_color(t.dim).child(r.hint))));
    });
    // Keep the highlighted row in view as it moves; a list scrolled by hand stays where it was put.
    if (this.shown !== this.at) { this.shown = this.at; this.scroll.scroll_to_item(top); }
    return v_flex().id("command-bar").track_focus(this.handle).size_full().bg(t.popover).text_size(13).text_color(t.foreground)
      .on_key_down((e, cx) => {
        const key = e.key;
        if (key === "escape") { if (this.step) this.back(cx); else this.close(); }
        else if (key === "down") this.at = rows.length ? (this.at + 1) % rows.length : 0;
        else if (key === "up") this.at = rows.length ? (this.at + rows.length - 1) % rows.length : 0;
        else if (key === "tab") { if (sel?.keep) sel.run(cx); }
        else if (key === "backspace" && this.step && !this.input.value()) this.back(cx);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().h(52).flex_none().px(16).gap(8).items_center().border_b(1).border_color(t.border)
        .when(!this.step, (e) => e.child(icon("search", 16, t.dim)))
        .when(Boolean(this.step), (e) => e.child(chip(this.step.resume || this.step.resumeWhere ? "Resume" : this.step.worktree ? "New worktree" : this.step.newSpace ? "New space" : "New agent", true)))
        .when(Boolean(this.step?.resume), (e) => e.child(chip(this.step.resume.name, false)))
        .when(!this.step?.resume && !this.step?.resumeWhere && this.step?.folder != null, (e) => e.child(chip(this.step.folder === "here" ? "This space" : this.step.folder.name, false)))
        .when(this.step?.space !== undefined, (e) => e.child(chip(this.step.space ? spaceName(spaces().find((s) => s.id === this.step.space)?.name) : "New space", false)))
        .when(!this.step?.resume && !this.step?.resumeWhere && this.step?.repo != null, (e) => e.child(chip(lastPart(this.step.repo), false)))
        .child(Input.new(this.input).flex_1().h(36).text_size(15).text_color(t.foreground))
        .child(div().id("cb-esc").flex_none().px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .child(h_flex().flex_1().min_h(0).items_start()
        .child(v_flex().id("cb-list").w(400).flex_none().h_full().p(6).gap(1).track_scroll(this.scroll).overflow_y_scroll().border_r(1).border_color(t.border)
          .children(list)
          .when(!rows.length, (e) => e.child(div().px(10).py(14).text_color(t.dim).child(this.emptyText()))))
        .child(v_flex().flex_1().min_w(0).h_full().p(18).gap(8)
          .when(Boolean(sel), (e) => e
            .child(div().text_size(11).font_semibold().text_color(t.dim).child(sel.group))
            .child(div().text_size(16).font_semibold().child(sel.name))
            .child(div().text_color(t.muted).child(sel.desc ?? "")))))
      .child(h_flex().h(34).flex_none().px(14).gap(14).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().flex_1().child(!this.step ? "" : this.step.resume || this.step.resumeWhere || this.step.folder == null || this.needsSpace() || this.needsRepo() ? "type to filter · ⌫ back" : "type the task · ⌫ back"))
        .child("↑↓ move")
        .child(`↵ ${sel?.verb ?? "Run"}`)
        .when(Boolean(sel?.keep), (e) => e.child("⇥ continue")));
  }
}
