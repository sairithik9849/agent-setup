// The worktree dialogs, opened as overlays of this mod:
//   { wt: "new", root, on, space }      New worktree: from a base branch, an existing branch, or a PR (root: any folder in the repo)
//   { wt: "remove", root, path, on, space }  Delete a worktree (and its branch) after showing what would be lost
//   { wt: "clean", root, on }           Clean up: every worktree of the repo with its state, pick and delete
// Open "new" and "remove" without a height: they are as tall as what they show, so their buttons are never cut off.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popover, ScrollHandle } from "gpui-base";
import { run, closeOverlay, notify, exec, knownAgents, readTextFile } from "herdr";
import { create, remove, inspect, list, prune, startBase, branches, openable, search, prNumber, fetchOrigin, repoName, mainRoot, sharedDirs, spacesOf, agentsIn } from "./wt.js";
import { worktreeName } from "./folders.js";
import { providerOf, loadAccounts, envFor, syncAccounts } from "./accounts.js";
import { loadPRs } from "./prs.js";
import { TS, C, icon, field as inputField } from "./ui.js";

const ago = (s) => { if (!s) return "–"; const d = Date.now() / 1000 - s; return d < 3600 ? `${Math.round(d / 60)}m` : d < 86400 ? `${Math.round(d / 3600)}h` : `${Math.round(d / 86400)}d`; };
const size = (kb) => (kb == null ? "–" : kb > 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : kb > 1024 ? `${Math.round(kb / 1024)} MB` : `${kb} KB`);

const PICK_W = 446; // the dialog's inner width: the list lines up with its button
const PICK_MAX = 50; // rows drawn at once; typing narrows the rest

export class WorktreeDialog {
  constructor(p, cx) {
    Object.assign(this, { kind: p.wt, root: p.root, on: p.on ?? null, path: p.path, overlay: p.overlay, busy: false, error: null });
    if (this.kind === "new") {
      this.mode = "new"; // new | existing | pr
      this.name = InputState.new({ placeholder: "feature/my-change" });
      this.name.on("change", (_e, cx) => cx.notify());
      this.name.on("submit", (_e, cx) => this.enter(cx));
      // What each list has picked ({ value, name }), and the one that is open: base | existing | pr.
      this.picked = {}; this.picking = null; this.at = 0;
      this.query = InputState.new({ placeholder: "Search" });
      this.query.on("change", (_e, cx) => { this.at = 0; this.listScroll.scroll_to_item(0); cx.notify(); });
      this.query.on("submit", (_e, cx) => this.pick(this.choices()[this.at], cx));
      this.listScroll = ScrollHandle.new(); this.button = cx.focus_handle();
      cx.timer.after(300, () => this.name.focus());
      this.agent = null; this.agents = [];
      cx.spawn(async (cx) => {
        const main = await mainRoot(this.root, this.on).catch(() => null);
        if (!main) { this.noRepo = true; this.error = `${this.root} isn't in a git repository, so it can't have worktrees.`; cx.notify(); return; }
        this.root = main;
        const base = await startBase(this.root, this.on);
        this.picked.base ??= { value: base, name: base };
        this.branchList = await branches(this.root, this.on);
        this.shares = sharedDirs(await readTextFile(`${this.root}/orca.yaml`, { on: this.on }).catch(() => null)).length > 0;
        this.agents = (await knownAgents({ on: this.on }).catch(() => [])).filter((a) => a.installed).slice(0, 4);
        cx.notify();
        // Branches pushed since the last fetch can be picked too.
        await fetchOrigin(this.root, this.on);
        this.branchList = await branches(this.root, this.on);
        cx.notify();
      });
    } else if (this.kind === "remove") {
      cx.spawn(async (cx) => { this.info = await inspect(this.path, this.on); cx.notify(); });
    } else if (this.kind === "clean") {
      this.rows = null; this.picked = new Set();
      cx.spawn(async (cx) => {
        const wts = await list(this.root, this.on);
        this.rows = wts.map((w) => ({ ...w, info: null }));
        cx.notify();
        for (const r of this.rows) { r.info = r.prunable ? { exists: false } : await inspect(r.path, this.on); cx.notify(); }
      });
    }
  }

  close() { closeOverlay(this.overlay); }

  btn(t, id, label, action, { primary = false, danger = false, disabled = false } = {}) {
    return div().id(id).h(30).px(12).flex().items_center().rounded(7).text_size(TS.body)
      .bg(disabled ? t.raised : danger ? t.blocked : primary ? t.solid : t.raised).text_color(disabled ? t.dim : danger ? C(t).on.status : primary ? C(t).on.solid : t.foreground)
      .when(!disabled, (e) => e.cursor_pointer().on_click(action)).child(label);
  }

  // ---------- New ----------
  async submitNew(cx) {
    this.busy = true; this.error = null; cx.notify();
    try {
      let branch = this.name.value().trim(), from;
      if (this.mode === "pr") {
        const n = this.picked.pr?.value;
        if (!n) throw new Error("Choose a pull request");
        const r = await exec("gh", ["pr", "view", String(n), "--json", "headRefName,isCrossRepository,title"], { cwd: this.root, on: this.on, timeout: 20000 });
        if (r.code !== 0) throw new Error("gh couldn't read that PR");
        const pr = JSON.parse(r.stdout);
        if (pr.isCrossRepository) throw new Error("That PR comes from a fork; check it out with the PR panel's AI review instead");
        branch = branch || pr.headRefName;
        from = { pr: n, head: pr.headRefName };
      } else if (this.mode === "existing") {
        branch = this.picked.existing?.value;
        if (!branch) throw new Error("Choose a branch");
        from = { existing: true };
      } else from = { base: this.picked.base?.value ?? "HEAD" };
      if (!branch) throw new Error("Enter a branch name");
      // On the active account (Accounts dialog), like every other way to start an agent.
      const pv = this.agent ? providerOf(this.agent) : null, env = pv ? envFor(await loadAccounts(), pv) : [];
      if (env.length) await syncAccounts(pv);
      const { path, prep } = await create(this.root, branch, from, this.on);
      run("space.new", { name: worktreeName(branch), folder: path, ...(this.on ? { machine: this.on } : {}), ...(this.agent ? { argv: [...env, ...this.agent.run] } : {}) });
      const extra = [prep.copied.length ? `copied ${prep.copied.join(", ")}` : "", prep.linked.length ? `linked ${prep.linked.join(", ")}` : "",
        prep.missing.length ? `missing ${prep.missing.join(", ")}` : "", prep.refused.length ? `refused ${prep.refused.join(", ")}` : ""].filter(Boolean).join(" · ");
      notify({ title: `Worktree ${branch} ready`, body: extra || "No .worktreeinclude files", level: "success" });
      this.close();
    } catch (e) { this.error = String(e.message ?? e); }
    this.busy = false; cx.notify();
  }

  enter(cx) { if (!this.busy && !this.noRepo) cx.spawn(async (cx) => this.submitNew(cx)); }

  // A list to search and pick from: the branch to start from, the branch to open, or the PR.
  openList(kind, cx) {
    this.picking = kind; this.at = 0; this.query.set_value(""); this.listScroll.scroll_to_item(0);
    if (kind === "pr" && !this.prs?.length) cx.spawn(async (cx) => {
      this.prs = null; this.prNote = null;
      const { slug, byBranch, error } = await loadPRs(this.root, this.on);
      this.prs = [...byBranch].map(([branch, p]) => ({ value: p.number, name: `#${p.number} ${p.title}`, text: `#${p.number} ${p.title} ${branch}`, hint: p.draft ? "draft" : "" }));
      this.prNote = !slug ? "This repo isn't on GitHub." : error ? "GitHub didn't answer. Check that gh is signed in, or type a PR number." : null;
      cx.notify();
    });
    cx.timer.after(50, () => this.query.focus());
    cx.notify();
  }
  closeList(cx) {
    this.picking = null;
    // Back to where Enter creates the worktree.
    cx.timer.after(50, () => (this.mode === "existing" ? this.button : this.name).focus());
    cx.notify();
  }
  pick(row, cx) {
    if (!row || row.off) return;
    this.picked[this.picking] = row; this.error = null; this.closeList(cx);
  }
  choices() {
    const q = this.query.value().trim(), refs = this.branchList ?? [], row = (b, off) => ({ value: b.name, name: b.name, hint: off ?? ago(b.at), off });
    if (this.picking === "base") {
      const rows = search(refs.map((b) => row(b)), q);
      // A tag or a commit isn't in the list.
      return /^[^\s-]\S*$/.test(q) && !refs.some((b) => b.name === q) ? [...rows, { value: q, name: q, hint: "tag or commit" }] : rows;
    }
    if (this.picking === "existing") return search(openable(refs).map((b) => row(b, b.open ? "open already" : undefined)), q);
    const n = prNumber(q), prs = this.prs ?? [], hit = n && prs.find((p) => p.value === n);
    return hit ? [hit, ...search(prs, String(n)).filter((p) => p !== hit)] : [...search(prs, q), ...(n ? [{ value: n, name: `#${n}`, hint: "by number" }] : [])];
  }

  picker(t, kind, label, empty, hint) {
    const on = this.picking === kind, cur = this.picked[kind], stop = (_e, cx) => cx.stop_propagation();
    const trigger = h_flex().id(`wtp-${kind}`).w(PICK_W).h(32).px(10).gap(8).items_center().rounded(7).border_1()
      .border_color(on || this.button.is_focused() ? t.accent : t.input).bg(t.background).cursor_pointer()
      .track_focus(this.button).on_key_down((e, cx) => {
        if (this.picking) return;
        if (e.key === "enter") this.enter(cx); else if (e.key === "down" || e.key === "space") this.openList(kind, cx); else return;
        cx.stop_propagation();
      })
      .child(div().flex_1().min_w(0).truncate().text_size(TS.body).text_color(cur ? t.foreground : t.dim).child(cur?.name ?? empty))
      .child(icon("chevron-down", 14, t.dim));
    const pop = Popover.new(`wtl-${kind}`).open(on).on_open_change((o, cx) => (o ? this.openList(kind, cx) : this.closeList(cx))).trigger(trigger);
    if (on) {
      const all = this.choices(), rows = all.slice(0, PICK_MAX), loading = kind === "pr" ? !this.prs : !this.branchList;
      const note = (text) => div().flex_none().px(8).py(6).text_size(TS.small).text_color(t.dim).child(text);
      pop.content(v_flex().id("wtl").w(PICK_W).mt(4).rounded(9).border_1().border_color(t.border).bg(t.popover).on_mouse_down("left", stop)
        .on_key_down((e, cx) => {
          if (e.key === "escape") this.closeList(cx);
          else if ((e.key === "down" || e.key === "up") && rows.length) {
            this.at = (this.at + (e.key === "down" ? 1 : rows.length - 1)) % rows.length;
            this.listScroll.scroll_to_item(this.at);
          } else return;
          cx.stop_propagation(); cx.notify();
        })
        .child(h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border).child(icon("search", 14, t.dim))
          .child(Input.new(this.query).flex_1().h_full().text_size(TS.body).text_color(t.foreground)))
        .child(v_flex().id("wtl-rows").max_h(260).p(4).gap(1).overflow_y_scroll().track_scroll(this.listScroll)
          .children(rows.map((r, i) => h_flex().id(`wtl-${r.value}`).h(28).flex_none().px(8).gap(8).items_center().rounded(6)
            .when(i === this.at, (e) => e.bg(t.selected)).when(!r.off, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(r, cx)))
            .child(div().flex_1().min_w(0).truncate().text_size(TS.body).text_color(r.off ? t.dim : t.foreground).child(r.name))
            .when(Boolean(r.hint), (e) => e.child(div().flex_none().text_size(TS.small).text_color(t.dim).child(r.hint)))))
          .when(!rows.length, (e) => e.child(note(loading ? "Loading…" : kind === "pr" && this.prNote ? this.prNote : this.query.value().trim() ? "Nothing matches" : kind === "pr" ? "No open pull requests from this repo's own branches. Ones from forks can't be opened here." : "No branches")))
          .when(all.length > rows.length, (e) => e.child(note(`${all.length - rows.length} more. Type to narrow it down.`)))));
    }
    return v_flex().gap(4).child(div().text_size(TS.meta).text_color(t.dim).child(label)).child(pop)
      .when(Boolean(hint), (e) => e.child(div().text_size(TS.small).text_color(t.dim).child(hint)));
  }

  viewNew(t) {
    const tab = (id, label) => div().id(`wtm-${id}`).px(10).py(4).rounded(6).cursor_pointer().text_size(TS.body)
      .bg(this.mode === id ? t.selected : t.background).text_color(this.mode === id ? t.foreground : t.muted)
      .hover((s) => s.bg(this.mode === id ? t.selected : t.hover)).on_click((_e, cx) => {
        this.mode = id; this.error = null;
        if (id !== "new" && !this.picked[id]) this.openList(id, cx); else this.closeList(cx);
      }).child(label);
    const field = (label, input, hint) => v_flex().gap(4).child(div().text_size(TS.meta).text_color(t.dim).child(label)).child(inputField(t, input, { size: "panel" }))
      .when(Boolean(hint), (e) => e.child(div().text_size(TS.small).text_color(t.dim).child(hint)));
    return v_flex().w_full().p(16).gap(12).text_color(t.foreground)
      .child(div().text_size(TS.title).font_semibold().child(`New worktree · ${repoName(this.root)}`))
      .child(h_flex().gap(4).child(tab("new", "New branch")).child(tab("existing", "Existing branch")).child(tab("pr", "From PR")))
      .when(this.mode === "new", (e) => e.child(field("Branch name", this.name)).child(this.picker(t, "base", "Branch from", "Choose a branch", "A branch, tag or commit. Starts on the branch your main checkout is on.")))
      .when(this.mode === "existing", (e) => e.child(this.picker(t, "existing", "Branch", "Choose a branch", "A branch that is open already can't be opened twice: to start from it, use New branch.")))
      .when(this.mode === "pr", (e) => e.child(this.picker(t, "pr", "Pull request", "Choose a pull request")).child(field("Local branch name (optional)", this.name, "Defaults to the PR's branch.")))
      .child(h_flex().gap(6).items_center().child(div().text_size(TS.meta).text_color(t.dim).child("Start"))
        .children([null, ...this.agents].map((a) => div().id(`wta-${a?.key ?? "none"}`).px(8).py(2).rounded(6).cursor_pointer().text_size(TS.body)
          .bg(this.agent?.key === a?.key ? t.selected : t.background).text_color(t.muted)
          .on_click((_e, cx) => { this.agent = a; cx.notify(); }).child(a?.name ?? "Shell only"))))
      .child(div().text_size(TS.small).text_color(t.dim).child(`Copies the files listed in .worktreeinclude from the main checkout${this.shares ? ", and links the shared folders listed in orca.yaml" : ""}.`))
      .when(Boolean(this.error), (e) => e.child(div().text_size(TS.body).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).justify_end()
        .child(this.btn(t, "wt-cancel", "Cancel", () => this.close()))
        .child(this.btn(t, "wt-create", this.busy ? "Creating…" : "Create", (_e, cx) => cx.spawn(async (cx) => this.submitNew(cx)), { primary: true, disabled: this.busy || Boolean(this.noRepo) })));
  }

  // ---------- Remove ----------
  async submitRemove(cx, { force }) {
    this.busy = true; this.error = null; cx.notify();
    try {
      for (const s of spacesOf(this.path, this.on)) run("space.close", { id: s.id, confirmed: true });
      const unmerged = (this.info?.unmerged ?? 0) > 0;
      const r = await remove(this.root, this.path, this.info?.branch, { force, deleteBranch: true, forceBranch: force && unmerged }, this.on);
      notify({ title: `Removed ${this.info?.branch ?? "worktree"}`, body: r.branchKept ? `Branch kept: ${r.branchKept}` : "Worktree and branch deleted", level: "success" });
      this.close();
    } catch (e) { this.error = String(e.message ?? e); }
    this.busy = false; cx.notify();
  }

  viewRemove(t) {
    const i = this.info, open = spacesOf(this.path, this.on).length;
    const running = agentsIn(this.path, this.on, ["working"]);
    const risks = !i ? [] : [
      i.dirty ? [t.blocked, `${i.dirty} uncommitted change${i.dirty === 1 ? "" : "s"} will be lost`] : null,
      i.unpushed > 0 ? [t.blocked, `${i.unpushed} commit${i.unpushed === 1 ? "" : "s"} not pushed`] : i.unpushed < 0 && i.unmerged > 0 ? [t.working, "Branch was never pushed"] : null,
      i.unmerged > 0 ? [t.working, `${i.unmerged} commit${i.unmerged === 1 ? "" : "s"} not in the default branch (branch kept unless you force)`] : null,
      running ? [t.blocked, `${running} agent${running === 1 ? " is" : "s are"} still working here`] : null,
    ].filter(Boolean);
    const safe = i && !risks.some(([c]) => c === t.blocked);
    return v_flex().w_full().p(16).gap(10).text_color(t.foreground)
      .child(div().text_size(TS.title).font_semibold().child(`Delete worktree ${i?.branch ?? ""}`))
      .child(div().text_size(TS.meta).text_color(t.dim).child(this.path))
      .when(!i, (e) => e.child(div().text_size(TS.body).text_color(t.dim).child("Checking what would be lost…")))
      .when(Boolean(i) && !risks.length, (e) => e.child(div().text_size(TS.body).text_color(t.done).child("Clean: nothing uncommitted, everything pushed and merged.")))
      .children(risks.map(([c, s], k) => h_flex().id(`risk-${k}`).gap(8).items_center().text_size(TS.body)
        .child(div().size(7).rounded(4).bg(c)).child(div().text_color(t.foreground).child(s))))
      .child(div().text_size(TS.small).text_color(t.dim).child(`${open ? `Closes its ${open > 1 ? `${open} spaces` : "space"}, removes` : "Removes"} the folder, then deletes the branch (kept when it has unmerged commits).`))
      .when(Boolean(this.error), (e) => e.child(div().text_size(TS.body).text_color(t.blocked).child(this.error)))
      .child(h_flex().pt(4).gap(8).justify_end()
        .child(this.btn(t, "wr-cancel", "Cancel", () => this.close()))
        .when(Boolean(i) && !safe, (e) => e.child(this.btn(t, "wr-force", "Delete anyway", (_e, cx) => cx.spawn(async (cx) => this.submitRemove(cx, { force: true })), { danger: true, disabled: this.busy })))
        .when(Boolean(i) && safe, (e) => e.child(this.btn(t, "wr-ok", this.busy ? "Deleting…" : "Delete", (_e, cx) => cx.spawn(async (cx) => this.submitRemove(cx, { force: false })), { danger: true, disabled: this.busy }))));
  }

  // ---------- Clean up ----------
  async submitClean(cx) {
    this.busy = true; cx.notify();
    const done = [], kept = [];
    for (const r of this.rows.filter((r) => this.picked.has(r.path))) {
      try {
        if (r.prunable || !r.info?.exists) { await prune(this.root, this.on); done.push(r.branch ?? r.path); continue; }
        for (const s of spacesOf(r.path, this.on)) run("space.close", { id: s.id, confirmed: true });
        const res = await remove(this.root, r.path, r.branch, { force: false, deleteBranch: true }, this.on);
        done.push(r.branch); if (res.branchKept) kept.push(r.branch);
      } catch (e) { kept.push(`${r.branch}: ${String(e.message ?? e).slice(0, 80)}`); }
    }
    notify({ title: `Cleaned up ${done.length} worktree${done.length === 1 ? "" : "s"}`, body: kept.length ? `Kept / failed: ${kept.join("; ")}` : "Done", level: kept.length ? "warning" : "success" });
    this.close();
  }

  viewClean(t) {
    const rows = this.rows ?? [];
    const state = (r) => {
      const i = r.info;
      if (r.prunable || (i && !i.exists)) return [t.dim, "stale (folder gone)", true];
      if (!i) return [t.dim, "checking…", false];
      if (i.dirty) return [t.blocked, `${i.dirty} uncommitted`, false];
      if (i.unpushed > 0) return [t.blocked, `${i.unpushed} unpushed`, false];
      if (i.unmerged === 0) return [t.done, "merged", true];
      return [t.working, `${i.unmerged} not merged`, false];
    };
    return v_flex().size_full().p(16).gap(8).text_color(t.foreground)
      .child(div().text_size(TS.title).font_semibold().child(`Clean up worktrees · ${repoName(this.root)}`))
      .child(div().text_size(TS.small).text_color(t.dim).child("Merged and stale worktrees are pre-selected. Ones with uncommitted or unpushed work can't be picked here; use Delete on the row."))
      .when(!this.rows, (e) => e.child(div().text_size(TS.body).text_color(t.dim).child("Reading worktrees…")))
      .when(Boolean(this.rows) && !rows.length, (e) => e.child(div().text_size(TS.body).text_color(t.dim).child("No linked worktrees.")))
      .child(v_flex().id("wc-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2).children(rows.map((r, k) => {
        const [c, label, ok] = state(r);
        if (ok && r.info && !this.autoPicked?.has(r.path)) { (this.autoPicked ??= new Set()).add(r.path); this.picked.add(r.path); }
        const on = this.picked.has(r.path);
        return h_flex().id(`wc-${k}`).h(30).px(6).gap(8).items_center().rounded(6).text_size(TS.body)
          .when(ok, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { on ? this.picked.delete(r.path) : this.picked.add(r.path); cx.notify(); }))
          .child(div().size(13).flex_none().rounded(3).border_1().border_color(on ? t.accent : t.input).when(on, (e) => e.bg(t.accent)).when(!ok, (e) => e.opacity(0.3)))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.branch ?? r.path.split("/").pop()))
          .child(div().flex_none().text_color(c).child(label))
          .child(div().w(44).flex_none().text_right().text_color(t.dim).child(ago(r.info?.last)))
          .child(div().w(56).flex_none().text_right().text_color(t.dim).child(size(r.info?.kb)));
      })))
      .child(h_flex().gap(8).justify_end()
        .child(this.btn(t, "wc-cancel", "Cancel", () => this.close()))
        .child(this.btn(t, "wc-ok", this.busy ? "Deleting…" : `Delete ${this.picked?.size ?? 0}`, (_e, cx) => cx.spawn(async (cx) => this.submitClean(cx)),
          { danger: true, disabled: this.busy || !this.picked?.size })));
  }

  render(t) {
    return this.kind === "new" ? this.viewNew(t) : this.kind === "remove" ? this.viewRemove(t) : this.viewClean(t);
  }
}
