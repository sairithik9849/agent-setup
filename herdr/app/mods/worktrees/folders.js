// Shared lib (herdr-ranch/lib): install.sh copies it into each mod that lists it in lib.json.
// Which space-folders folder each space is in, for the sidebar and every mod that asks (rules ported from
// jankeesvw/herdr-space-folders @63a78b2, MIT), and starting a space in one.
import { shared, setShared, readTextFile, home, spaces, run, exec, notify } from "herdr";

// A rule takes a folder and everything in it. "~" is any home, "*" any one folder name, and a rule starting with
// neither "/" nor "~" is a folder name at any depth ("wbso-ai").
export function rule(pattern) {
  const p = pattern.trim().replace(/\/+$/, "");
  if (!p) return null;
  const body = p.replace(/^~/, "\u0000").split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")
    .replace("\u0000", "(?:/home/[^/]+|/Users/[^/]+|/root)");
  return new RegExp(`${/^[/~]/.test(p) ? "^" : "(?:^|/)"}${body}(?:/|$)`);
}

// The places a sidebar folder is made of, where an agent can be started: its start folder first, then every rule
// of "Collect spaces from" that is a plain path (starts with ~ or /, no *). A name ("wbso-ai") or a pattern
// ("~/code/client-*") collects spaces but is no place to start in.
const plainPath = (p) => /^[~/]/.test(p) && !p.includes("*");
const tidy = (p) => { const q = String(p ?? "").trim(); return q.length > 1 ? q.replace(/\/+$/, "") : q; };
export function reposOf(f) {
  const out = [];
  for (const p of [f?.path, ...String(f?.match ?? "").split(",")]) { const q = tidy(p); if (q && plainPath(q) && !out.includes(q)) out.push(q); }
  return out;
}
export const otherRules = (f) => String(f?.match ?? "").split(",").map(tidy).filter((p) => p && !plainPath(p));
// "~/code/api" -> "api": what a space made there is called.
export const lastPart = (p) => tidy(p).split("/").filter(Boolean).pop() ?? "";
// Is `p` a folder path a space can start in (as typed in the folder editor)?
export const isPlainPath = (p) => plainPath(tidy(p));

// Everything that puts a space in the folder by itself.
const rulesOf = (f) => [...reposOf(f), ...otherRules(f)];
// A folder with none of those holds the spaces put in it by hand. One that has them holds the spaces working
// there and nothing else.
export const byHand = (f) => !rulesOf(f).length;

// How deep into the path a folder's rules reach: 0 when none match. A rule that takes ~/code/client wins over one
// that takes ~/code; a bare "*" reaches least (it matches the first slash) but still counts.
const reach = (f, path) => !path ? 0 : Math.max(0, ...rulesOf(f).map((p) => {
  const m = rule(p)?.exec(path);
  return m ? 1 + m.index + m[0].replace(/\/$/, "").length : 0;
}));

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// Linked worktrees live outside their repo, so no path rule for the repo reaches them. The sidebar, which asks git
// anyway, keeps each one's main checkout here: { "<machine, or nothing>:<worktree>": "<main checkout>" }. Shared
// state outlives a restart, so a worktree doesn't sit in Recent until git has answered again.
export const CHECKOUTS = "space-folders.checkouts";
export const checkoutKey = (machine, path) => `${machine ?? ""}:${path}`;
// `path`, inside a worktree, as the same place in its main checkout; null when it is in none.
function inCheckout(machine, path) {
  if (!path) return null;
  const at = checkoutKey(machine, path);
  const hit = Object.entries(shared(CHECKOUTS) ?? {}).find(([top]) => at === top || at.startsWith(top + "/"));
  return hit ? hit[1] + at.slice(hit[0].length) : null;
}

// What a worktree's space is called: its branch without the owner or type before the last "/", the ticket in
// capitals. "you/abc-123-fix-login" -> "ABC-123 fix login". One plain word ("prod") stays as it is.
const CAPS = new Set(["ai", "api", "ci", "cli", "css", "db", "id", "mcp", "pr", "sdk", "sql", "ui", "url", "ux"]);
export function worktreeName(branch) {
  const last = branch.split("/").pop();
  // ponytail: any short word and a number reads as a ticket ("node-20-x" -> "NODE-20 x"); list the team keys if that gets in the way.
  const [, ticket = "", rest] = /^((?!(?:fix|bug|feat|test)-)[a-z]{2,5}-\d+(?![^-_]))?[-_]*(.*)$/i.exec(last);
  // Not between digits: "2026-12-25" is one word.
  const words = rest.replace(/(?<!\d)[-_]+|[-_]+(?!\d)/g, " ").trim().split(" ").filter(Boolean).map((w) => (CAPS.has(w) ? w.toUpperCase() : w));
  if (!ticket && words.length > 1) words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return [ticket.toUpperCase(), ...words].filter(Boolean).join(" ") || branch;
}

// The spaces of a worktree on one machine: those whose first terminal is in it now. One that only has another
// pane there, or was made there and left, isn't: deleting a worktree closes these.
const within = (path, top) => path === top || Boolean(path?.startsWith(top + "/"));
export const spacesAt = (sp, ps, machine, top) => sp.filter((s) => (s.machine ?? null) === (machine ?? null) && within(place(s, ps), top));

// Spaces sharing a worktree: the first is called after it, the next "… 2", so lists outside the sidebar tell them
// apart. Under the worktree's own heading that reads "Space 1", "Space 2". A typed name stays as it is.
export function freeName(title, others) {
  for (let n = 1; ; n++) { const name = n > 1 ? `${title} ${n}` : title; if (!others.includes(name)) return name; }
}
export function nameUnder(title, name) {
  if (name === title) return "Space 1";
  const n = name.startsWith(`${title} `) ? name.slice(title.length + 1) : "";
  return /^\d+$/.test(n) ? `Space ${n}` : name;
}

// A space's id as its own machine knows it, which is how that machine's folders keep it.
export const localId = (s) => (s.machine ? s.id.slice(s.machine.length + 1) : s.id);

// The folder a space shows in, or null. `data`: its machine's folders. Dragged out of every folder ("") it stays
// out; put in one that goes by hand it stays there; otherwise the folder whose rules reach deepest into where it
// is now (the first on a tie), so a terminal that `cd`s away leaves and one that `cd`s in joins. A worktree no
// folder takes by its own path goes where its main checkout would.
export function folderOf(s, { list = [], of = {} }, ps) {
  const put = of[localId(s)];
  if (put === "") return null;
  if (list.some((f) => f.id === put && byHand(f))) return put;
  const here = place(s, ps);
  return (deepest(list, here) ?? deepest(list, inCheckout(s.machine, here)))?.id ?? null;
}
function deepest(list, path) {
  let best = null, most = 0;
  for (const f of list) { const n = reach(f, path); if (n > most) { best = f; most = n; } }
  return best;
}

// A new space for the sidebar folder `into` (none: in no folder), starting in `folder`: "~" and all, by default the
// first path of `into`, else Herdr's own pick. Herdr names no id back, so the sidebar takes the first space that
// appears as this one (see its adopt). The space gets no name: Herdr calls it after where it is, which is also what
// decides its folder.
const homes = {}; // machine -> its home, asked once
export async function newSpace({ machine = null, into = null, folder = reposOf(into)[0] ?? null, ...rest } = {}) {
  // It has only names or patterns: a space started anywhere else wouldn't show in it.
  if (into && !folder && !byHand(into)) { notify({ title: `${into.name} has no path to start in`, body: "Right-click it and pick Edit folder… to add one.", level: "warning" }); return; }
  // No await for this computer: the menu that asked closes at once, and closing cancels whatever still waits.
  if (folder?.startsWith("~")) {
    if (machine) homes[machine] ??= (await exec("sh", ["-c", 'printf %s "$HOME"'], { on: machine }).catch(() => null))?.stdout.trim();
    const at = machine ? homes[machine] : home();
    folder = at ? at + folder.slice(1) : null; // the machine is away: Herdr says so
  }
  setShared("space-folders.new", { machine, id: into?.id ?? null, before: spaces().map((s) => s.id), until: Date.now() + 60000 });
  run("space.new", { ...rest, ...(machine ? { machine } : {}), ...(folder ? { folder } : {}) });
}

// Live data from the space-folders mod (shared state), else its file.
export async function loadFolders() {
  const live = shared("space-folders")?.[""];
  if (live?.list) return live;
  try { return JSON.parse((await readTextFile(home() + "/.config/herdr-space-folders.json")) ?? "null") ?? { list: [], of: {} }; }
  catch { return { list: [], of: {} }; }
}
