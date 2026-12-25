// Reads what lsof and ps print, and decides whose port it is. No Herdr imports, so tests/ports runs it in Node.

const last = (path) => path.split("/").filter(Boolean).pop() ?? path;
const inside = (path, dir) => path === dir || path.startsWith(dir + "/");

// `lsof -Fpcn`: one field a line. p<pid> starts a process, c<name> names it, n<address> is one listening socket.
export function listeners(out) {
  const found = new Map();
  let pid = 0, name = "";
  for (const line of String(out ?? "").split("\n")) {
    const v = line.slice(1);
    if (line[0] === "p") { pid = Number(v); name = ""; }
    else if (line[0] === "c") name = v;
    else if (line[0] === "n") {
      const at = v.lastIndexOf(":"), host = v.slice(0, at), port = Number(v.slice(at + 1)), key = `${pid}:${port}`;
      // A server on both IPv4 and IPv6 is one row.
      if (pid && port > 0 && !found.has(key)) found.set(key, { key, pid, port, name, host: ["*", "0.0.0.0", "[::]"].includes(host) ? "localhost" : host });
    }
  }
  return [...found.values()].sort((a, b) => a.port - b.port || a.pid - b.pid);
}

// `lsof -d cwd -Fpn` -> Map(pid -> folder)
export function folders(out) {
  const map = new Map();
  let pid = 0;
  for (const line of String(out ?? "").split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") map.set(pid, line.slice(1));
  }
  return map;
}

// `ps -axo pid=,ppid=` -> Map(pid -> parent)
export const parents = (out) => new Map(String(out ?? "").split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter(([pid]) => pid));

// Whose port: { key, name, space, path }, or null for a program that isn't part of any workspace. `w`:
//   parent     Map(pid -> parent)          cwd    Map(pid -> folder)
//   terminals  Map(pid -> space id)        repos  Map(folder -> { top, root }): its checkout, and that repo's main one
//   spaces     [{ id, name, path }]        places [{ name, path }]: the sidebar's folders       home
export function ownerOf(port, w) {
  const ofSpace = (s) => ({ key: s.id, name: s.name, space: s.id, path: s.path });
  // Started from a space's terminal: that space's, wherever the program went from there.
  for (let pid = port.pid, n = 0; pid > 1 && n < 64; pid = w.parent.get(pid), n++) {
    const s = w.terminals.has(pid) && w.spaces.find((x) => x.id === w.terminals.get(pid));
    if (s) return ofSpace(s);
  }
  // Detached from its terminal, or started outside Herdr: the folder it runs in decides.
  const cwd = w.cwd.get(port.pid);
  if (!cwd) return null;
  const repo = w.repos.get(cwd);
  if (repo && repo.root !== w.home && [...w.spaces, ...w.places].some((x) => w.repos.get(x.path)?.root === repo.root)) {
    const s = w.spaces.find((x) => w.repos.get(x.path)?.top === repo.top);
    return s ? ofSpace(s) : { key: repo.top, name: w.places.find((x) => x.path === repo.top)?.name ?? last(repo.top), space: null, path: repo.top };
  }
  // A space at home (or above it) would claim every program on the computer. The same goes for a home that is a repository.
  const near = [...w.spaces, ...w.places].filter((x) => x.path && !inside(w.home, x.path) && inside(cwd, x.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (!near) return null;
  return near.id ? ofSpace(near) : { key: near.path, name: near.name, space: null, path: near.path };
}

export function group(ports, w) {
  const groups = new Map(), external = [];
  for (const p of ports) {
    const o = ownerOf(p, w);
    if (!o) external.push(p);
    else if (groups.has(o.key)) groups.get(o.key).ports.push(p);
    else groups.set(o.key, { ...o, ports: [p] });
  }
  return { groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key)), external };
}
