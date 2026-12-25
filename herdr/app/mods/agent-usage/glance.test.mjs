import { usageView as view } from "../../../../docs/tests/usage-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { events } from "../../../../docs/tests/mod-view.mjs";
import { AGENTS, CLAUDE_QUOTA_NETWORK, CODEX_QUOTA_NETWORK, AGY_QUOTA_NETWORK, COPILOT_QUOTA_NETWORK, OMP_QUOTAS, OMP_QUOTA_NETWORK, quotaAgentsOn } from "./usage-agents.js";
import { mergeAgy, codexFiveHour, beginCheck, beginClaudeCheck, beginCodexCheck, POLL_SOURCES, settingsSources, ONLINE_CHECKS, HIDDEN_QUOTAS, QUOTA_LINKS, quotaPrefs, quotaId, ompFlags, MISTRAL_LOGIN, logInToMistral } from "./subscriptions.js";
import { widgetRows, dur, codexPick, codexLast, sampledCodexWeek } from "./limits.js";
import { WEEK_MS, HOUR_MS } from "./pace.js";

const source = new URL("glance.js", import.meta.url);
const dashboard = "agent-usage.limits";

function widget(state, host = {}) {
  const { cx, settle } = events();
  const mod = view(source, { layoutOptions: () => ({}), mergeAgy, codexFiveHour, settingsSources, beginCheck, beginClaudeCheck, beginCodexCheck, POLL_SOURCES, setShared: (key, value) => { state[key] = value; }, AGENTS, quotaAgentsOn, quotaPrefs, ompFlags, widgetRows, dur, shared: key => state[key],
    appHome: () => "/fixture", checking: () => true, app: () => ({ active: true }), theme: () => ({}), layout: () => null, ...host });
  mod.init(cx, "side");
  mod.side = (_t, rows) => rows;
  return { mod, cx, settle };
}

test("Agy sidebar checks report the newest group observation, not the poll start", async () => {
  const state = { [AGY_QUOTA_NETWORK]: true };
  const now = Date.now();
  const agy = { gemini: { label: "Agy Gemini", at: now - 1000, week: { pct: 10, resets: now + WEEK_MS } },
    "3p": { label: "Agy Claude/GPT", at: now - 2000, week: { pct: 50, resets: now + WEEK_MS } } };
  const { mod } = widget(state, { exec: async () => ({ code: 0, stdout: JSON.stringify({ limits: { agy } }) }) });
  await mod.readAgy();
  assert.equal(state[ONLINE_CHECKS].find(c => c.id === "agy").success, agy.gemini.at);
});

test("Vibe polls publish the monthly reading to Settings and stop when permission is withdrawn", async () => {
  const now = Date.now(), calls = [];
  const state = { "agent-usage.claude": false, "agent-usage.codex": false };
  const { mod, cx, settle } = widget(state, {
    exec: async (_cmd, args) => {
      const online = args.includes("--mistral-quota-network");
      calls.push(online);
      const mistral = { at: now, month: { start: now - WEEK_MS, resets: now + 3 * WEEK_MS, pct: 18 } };
      return { code: 0, stdout: JSON.stringify({ limits: online ? { mistral } : {} }) };
    },
  });
  await mod.look(cx, true);
  state["agent-usage.mistralQuotaNetwork"] = true;
  mod.render(cx);
  await settle();
  await mod.look(cx, false);
  assert.deepEqual(calls, [false, true, false]);
  assert.equal(mod.shown[0].agent, "mistral");
  assert.equal(mod.shown[0].pct, 18);
  assert.equal(mod.shown[0].month, true);
  assert.equal(settingsSources(key => state[key]).mistral.pct, 18);
  state["agent-usage.mistralQuotaNetwork"] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  assert.equal(calls.at(-1), false);
});

test("a signed-out Vibe replaces the saved reading and is checked every minute after a login starts", async () => {
  let now = Date.now(), signedIn = true;
  const state = { "agent-usage.claude": false, "agent-usage.codex": false, "agent-usage.mistralQuotaNetwork": true };
  const runs = [], calls = [];
  const { mod, cx } = widget(state, {
    Date: class extends Date { static now() { return now; } },
    MISTRAL_LOGIN, logInToMistral, home: () => "/demo", run: (...args) => runs.push(args),
    exec: async (_cmd, args) => {
      const online = args.includes("--mistral-quota-network");
      calls.push(online);
      const mistral = { at: now, month: { start: now - WEEK_MS, resets: now + 3 * WEEK_MS, pct: 18 } };
      return { code: 0, stdout: JSON.stringify({ limits: !online ? {} : signedIn ? { mistral } : { mistralSignedOut: true } }) };
    },
  });
  const poll = async (ms) => {
    now += ms;
    calls.length = 0;
    await mod.look(cx, false);
    return calls.includes(true);
  };
  assert.equal(await poll(0), true);
  assert.equal(mod.shown[0].pct, 18);
  signedIn = false;
  assert.equal(await poll(5 * 60_000), true);
  assert.deepEqual(Array.from(mod.shown, x => [x.agent, x.login, x.pct]), [["mistral", true, undefined]]);
  assert.equal(await poll(60_000), false);

  mod.logIn({ stop_propagation() {} });
  state[MISTRAL_LOGIN] = now; // The helper reads the real clock.
  assert.equal(runs[0][0], "space.new");
  assert.equal(runs[0][1].machine, ""); // This computer, also while a remote space is shown.
  // The program first: Herdr passes this to the person's shell, and fish and PowerShell have no program "exec".
  assert.deepEqual(Array.from(runs[0][1].argv), ["vibe", "--setup"]);
  assert.equal(await poll(60_000), true);
  assert.equal(await poll(60_000), true);
  signedIn = true;
  assert.equal(await poll(60_000), true);
  assert.equal(mod.shown[0].pct, 18);
  assert.equal(await poll(60_000), false);
});

test("online polls require each opt-in, respect the five-minute cadence and refresh on demand", async () => {
  let now = Date.now();
  const state = { "agent-usage.claude": false, "agent-usage.codex": false };
  const calls = [];
  const { mod, cx, settle } = widget(state, {
    Date: class extends Date { static now() { return now; } },
    exec: async (cmd, args) => {
      assert.equal(cmd, "node");
      calls.push(args.slice(1).join(" "));
      const agy = { gemini: { label: "Agy Gemini", at: now, week: { pct: 10, resets: now + WEEK_MS } } };
      return { code: 0, stdout: JSON.stringify({ limits: args.includes("--agy-limits") ? { agy } : {} }) };
    },
  });
  // omp's recorded limits are on by default and ride on every local limits step.
  const local = "--limits --no-claude --no-codex --omp-quotas", online = "--limits --no-claude --no-codex --copilot-quota-network --omp-quotas", agy = "--agy-limits --agy-quota-network";
  await mod.look(cx, true);
  assert.deepEqual(calls.splice(0), [local]);
  state[AGY_QUOTA_NETWORK] = true;
  mod.render(cx);
  await settle();
  assert.deepEqual(calls.splice(0), [local, agy]);
  assert.equal(mod.shown[0].agent, "agy:gemini");
  state[COPILOT_QUOTA_NETWORK] = true;
  mod.render(cx);
  await settle();
  assert.deepEqual(calls.splice(0), [online]);
  now += 60_000;
  await mod.look(cx, false);
  assert.deepEqual(calls.splice(0), [local]);
  now += 240_000;
  await mod.look(cx, false);
  assert.deepEqual(calls.splice(0), [online, agy]);
  await mod.look(cx, true, true);
  assert.deepEqual(calls.splice(0), [online, agy]);
  state[AGY_QUOTA_NETWORK] = false;
  state["agent-usage.copilot"] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  assert.deepEqual(calls, ["--limits --no-claude --no-codex --no-copilot --omp-quotas"]);
});

test("revoking Agy permission hides its snapshot and ignores an in-flight reply", async () => {
  const now = Date.now(), week = { at: now, pct: 75, resets: now + WEEK_MS };
  const state = { [AGY_QUOTA_NETWORK]: true, [dashboard]: { at: now, agy: { gemini: { label: "Agy Gemini", at: now, week } } },
    "agent-usage.claude": false, "agent-usage.codex": false, "agent-usage.copilot": false };
  const { mod, cx, settle } = widget(state);
  let release;
  mod.readAgy = () => new Promise(resolve => { release = resolve; });
  mod.readLimits = async () => ({ limits: {} });
  assert.equal(mod.render(cx)[0].pct, 75);
  const pending = mod.look(cx, true, true);
  state[AGY_QUOTA_NETWORK] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  release({ gemini: { label: "Agy Gemini", at: now, week: { ...week, pct: 80 } } });
  await pending;
  assert.deepEqual(mod.render(cx), []);
  assert.equal(mod.agy, null);
});

test("independent files are polled with every agent off and disappear on deletion", async () => {
  const now = Date.now();
  const q = { provider: "claude", source: "pi", account: "demo", at: now, week: { pct: 0, resets: now + WEEK_MS } };
  const state = Object.fromEntries(AGENTS.map(a => ["agent-usage." + a.id, false]));
  const { mod, cx } = widget(state);
  mod.readLimits = async () => ({ quotas: [q] });
  await mod.look(cx, true);
  const [row] = mod.render(cx);
  assert.equal(row.pct, 0);
  assert.equal(row.agent, quotaId(q));
  assert.match(mod.tip(row), /demo/);
  state["names.hidden"] = true;
  assert.doesNotMatch(mod.tip(mod.render(cx)[0]), /demo/);
  state[HIDDEN_QUOTAS] = { [quotaId(q)]: true };
  assert.deepEqual(mod.render(cx), []);
  state[HIDDEN_QUOTAS] = {};
  assert.equal(mod.render(cx).length, 1);
  mod.readLimits = async () => undefined;
  await mod.look(cx, false);
  assert.equal(mod.shown.length, 1);
  mod.readLimits = async () => ({ limits: {} });
  await mod.look(cx, false);
  assert.deepEqual(mod.shown, []);
});

test("linking and unlinking dashboard readings never overwrites the original values", () => {
  const now = Date.now(), resets = now + WEEK_MS;
  const q = { provider: "claude", source: "pi", at: now, week: { pct: 32, resets } };
  const state = { [dashboard]: { at: now, quotas: [q], claude: { at: now - HOUR_MS, pct: 20, resets } } };
  const { mod, cx } = widget(state);
  const rows = () => mod.render(cx).map(row => [row.agent, row.pct]);
  const separate = [["claude", 20], [quotaId(q), 32]];
  assert.deepEqual(rows(), separate);
  state[QUOTA_LINKS] = { [quotaId(q)]: "claude" };
  assert.deepEqual(rows(), [["claude", 32]]);
  state[QUOTA_LINKS] = {};
  assert.deepEqual(rows(), separate);
});

test("the sidebar scrolls past six readings, remembers automatic heights and respects custom ones", () => {
  const block = { id: "usage-side", size: { px: 62 } };
  const store = new Map();
  const host = { layout: () => block, run: (_cmd, { px }) => { block.size.px = px; },
    localStorage: { setItem: (k, v) => store.set(k, v), getItem: k => store.get(k), removeItem: k => store.delete(k) } };
  const { mod } = widget({}, host);
  for (const [rows, height] of [[3, 84], [4, 104], [5, 124], [6, 144], [9, 144]]) {
    mod.fitBlock(rows);
    assert.equal(block.size.px, height);
    assert.equal(mod.scrollRows(Array(rows)), rows > 6);
  }
  widget({}, host).mod.fitBlock(2);
  assert.equal(block.size.px, 62);
  block.size.px = 104;
  mod.fitBlock(5);
  assert.equal(block.size.px, 104);
  assert.equal(mod.scrollRows(Array(5)), true);
});

test("inactive init and settings changes only read local data and leave both checks due", async () => {
  let active = false;
  const state = { "agent-usage.codex": false, [AGY_QUOTA_NETWORK]: true, [COPILOT_QUOTA_NETWORK]: true };
  const calls = [];
  const { cx, settle } = events();
  cx.timer = { every() { return { cancel() {} }; } };
  // Use the real init path, including its initial automatic poll.
  const real = view(source, { layoutOptions: () => ({}), mergeAgy, codexFiveHour, settingsSources, beginCheck, beginCodexCheck, POLL_SOURCES, setShared: (key, value) => { state[key] = value; }, AGENTS, quotaAgentsOn, quotaPrefs, ompFlags, widgetRows, shared: k => state[k],
    appHome: () => "/fixture", checking: () => false, app: () => ({ active }), theme: () => ({}), layout: () => null,
    exec: async (_, args) => { calls.push(...args.filter(x => x.endsWith("-quota-network"))); return { code: 0, stdout: '{"limits":{}}' }; } });
  real.side = () => [];
  real.fitBlock = () => {};
  real.init(cx, "side");
  await settle();
  state["agent-usage.claude"] = false;
  real.render(cx);
  await settle();
  assert.deepEqual(calls, []);
  active = true;
  await real.look(cx, false);
  assert.deepEqual(calls.splice(0), ["--copilot-quota-network", "--agy-quota-network"]);
  active = false;
  await real.look(cx, true, true);
  assert.deepEqual(calls, ["--copilot-quota-network", "--agy-quota-network"]);
});

test("a slow dashboard cannot roll back newer files or resurrect a deleted source", async () => {
  const now = Date.now(), state = { "agent-usage.codex": false };
  const q = (at, pct) => ({ provider: "claude", source: "pi", at, week: { pct, resets: now + WEEK_MS } });
  const { mod, cx } = widget(state);
  mod.readLimits = async () => ({ quotasAt: now, quotas: [q(now, 42)] });
  await mod.look(cx, false);
  state[dashboard] = { at: now + 100, quotasAt: now - 100, quotas: [q(now - 100, 12)] };
  assert.equal(mod.render(cx)[0].pct, 42);
  mod.readLimits = async () => ({ quotasAt: now + 200 });
  await mod.look(cx, false);
  state[dashboard] = { at: now + 300, quotasAt: now + 150, quotas: [q(now, 42)] };
  assert.deepEqual(mod.render(cx), []);
  let finish;
  mod.readLimits = () => new Promise(resolve => { finish = resolve; });
  const poll = mod.look(cx, false);
  state[dashboard] = { at: now + 400, quotasAt: now + 250, quotas: [q(now, 50)] };
  finish({ quotasAt: now + 350, quotas: [q(now + 320, 70)] });
  await poll;
  assert.equal(mod.render(cx)[0].pct, 70);
});

test("settings follow sidebar-only discoveries and deletions while preserving remote CLI sources", async () => {
  const now = Date.now(), state = { "agent-usage.claude": false, "agent-usage.codex": false,
    [COPILOT_QUOTA_NETWORK]: true, [dashboard]: { at: now - 500, online: [{ machine: "remote", at: now - 500 }] } };
  const q = { provider: "claude", source: "pi", at: now, week: { pct: 42, resets: now + WEEK_MS, trail: [[now, 42]] } };
  const cli = { at: now, pct: 42, resets: now + WEEK_MS, start: now - WEEK_MS };
  let doc = { at: now, quotasAt: now, quotas: [q], limits: { copilotOnline: cli } };
  const { mod, cx } = widget(state, { exec: async () => ({ code: 0, stdout: JSON.stringify(doc) }) });
  const sources = () => settingsSources(k => state[k]);
  await mod.look(cx, true, true);
  assert.equal(state[ONLINE_CHECKS][0].ok, true);
  assert.equal(sources().quotas[0].week.pct, 42);
  assert.equal(sources().quotas[0].week.trail, undefined);
  assert.deepEqual(sources().online.map(x => x.machine), [null, "remote"]);
  state[HIDDEN_QUOTAS] = { [quotaId(q)]: true, "cli:copilot:": true, "cli:copilot:remote": true };
  mod.render(cx);
  assert.equal(mod.allHidden, true);
  doc = { at: now + 1, quotasAt: now + 1, limits: {} };
  await mod.look(cx, true, true);
  assert.equal(state[ONLINE_CHECKS][0].ok, false);
  assert.equal(state[ONLINE_CHECKS][0].success, now);
  assert.equal(sources().quotas.length, 0);
  assert.deepEqual(sources().online.map(x => x.machine), ["remote"]);
  assert.equal(mod.allHidden, false);
});

test("settings and sidebar retire a replaced login even if its cache is older", async () => {
  const now = Date.now(), cache = { at: now - 60_000, resets: now + WEEK_MS, start: now - WEEK_MS, cacheKey: "original", pct: 40 };
  const state = { "agent-usage.codex": false, "agent-usage.claude": false, [dashboard]: { at: now - 100, copilot: cache } };
  const { mod, cx } = widget(state);
  const poll = async reading => {
    mod.readLimits = async () => ({ limits: { copilot: reading } });
    await mod.look(cx, false);
    assert.equal(settingsSources(k => state[k]).copilot?.cacheKey, mod.copilot?.cacheKey);
  };
  await poll({ ...cache, at: now - 120_000, cacheKey: "different" });
  assert.equal(mod.copilot.cacheKey, "different");
  await poll(null);
  assert.equal(mod.copilot, null);
  state[dashboard] = { at: now + 100, scanAt: now - 50, copilot: { ...cache, cacheMachine: "other" } };
  await poll({ ...cache, at: now - 120_000, cacheKey: "different" });
  assert.equal(mod.copilot.cacheMachine, "other");
});

test("a pending Agy poll keeps its newer week when a dashboard with a live short window publishes", async () => {
  const now = Date.now(), state = { [AGY_QUOTA_NETWORK]: true, "agent-usage.codex": false, "agent-usage.claude": false };
  const { mod, cx } = widget(state);
  mod.readLimits = async () => ({ limits: {} });
  let finish;
  mod.readAgy = () => new Promise(resolve => { finish = resolve; });
  const pending = mod.look(cx, true, true);
  state[dashboard] = { at: now + 10, agy: { gemini: { label: "Agy Gemini", at: now - 3000, week: { pct: 35, resets: now + WEEK_MS },
    shortAt: now - 500, fiveHour: { pct: 11, resets: now + HOUR_MS }, shortMachine: "other" } } };
  finish({ gemini: { label: "Agy Gemini", at: now, week: { pct: 56, resets: now + WEEK_MS } } });
  await pending;
  assert.equal(mod.agy.gemini.week.pct, 56);
  assert.equal(mod.agy.gemini.at, now);
  assert.equal(mod.agy.gemini.fiveHour.pct, 11);
  assert.equal(mod.agy.gemini.shortAt, now - 500);
  assert.equal(mod.agy.gemini.shortMachine, "other");
  state[dashboard] = { at: now + 20, agy: { gemini: { label: "Agy Gemini", at: now - 1000, week: { pct: 15, resets: now + WEEK_MS } } } };
  mod.render(cx);
  assert.equal(mod.agy.gemini.week.pct, 56);
});

test("Copilot cache scan time orders overlapping cache reads and deletions independently of quota age", () => {
  const now = Date.now(), previous = { at: now - 1, cacheKey: "a" }, next = { at: now - 200, cacheKey: "b" };
  const state = { [dashboard]: { at: now + 40, scanAt: now, cacheAt: now + 30, copilot: next } };
  const { mod } = widget(state);
  const poll = (time, copilot) => mod.publishSources({ cacheAt: now + time, limits: { copilot } }, now + 5, false);
  poll(10, previous);
  assert.equal(mod.copilot.cacheKey, "b");
  state[dashboard].copilot = null;
  poll(20, previous);
  assert.equal(mod.copilot, null);
  poll(35, previous);
  assert.equal(mod.copilot.cacheKey, "a");
  poll(36, next);
  assert.equal(mod.copilot.cacheKey, "b");
  poll(35, previous);
  assert.equal(mod.copilot.cacheKey, "b");
  poll(38, null);
  assert.equal(mod.copilot, null);
});

test("Copilot compares local CLI observation times and keeps remote readings through failed polls", () => {
  const now = Date.now(), remote = { machine: "remote", at: now - 100 };
  const full = { machine: null, at: now + 30, pct: 42 };
  const state = { [COPILOT_QUOTA_NETWORK]: true, [dashboard]: { at: now + 60, scanAt: now, online: [full, remote] } };
  const { mod } = widget(state);
  const poll = (started, at, expected) => {
    const copilotOnline = at && { at: now + at, pct: 11 };
    mod.publishSources({ limits: { copilotOnline } }, now + started, true);
    for (const readings of [mod.online, settingsSources(k => state[k]).online]) {
      assert.deepEqual(Array.from(readings, r => r.pct), [...expected, undefined]);
      assert.equal(readings.at(-1).machine, "remote");
    }
  };
  poll(10, 20, [42]);
  poll(15, null, [42]);
  poll(20, 40, [11]);
  poll(50, null, []);
  state[dashboard].scanAt = now + 70;
  state[dashboard].online = [remote];
  poll(60, 80, [11]);
});

test("an older dashboard result leaves the next Agy poll due five minutes after the sidebar poll", async () => {
  let now = Date.now(), checks = 0;
  const state = { [AGY_QUOTA_NETWORK]: true, "agent-usage.codex": false, "agent-usage.claude": false };
  const { mod, cx } = widget(state, { Date: class extends Date { static now() { return now; } } });
  mod.readLimits = async () => ({ limits: {} });
  mod.readAgy = async () => {
    checks++;
    return { gemini: { label: "Agy Gemini", at: now, week: { pct: 42, resets: now + WEEK_MS }, fiveHour: { pct: 15, resets: now + HOUR_MS } } };
  };
  await mod.look(cx, false);
  const first = now;
  now += 60_000;
  state[dashboard] = { at: now, agy: { gemini: { ...mod.agy.gemini, at: first - 1, shortAt: first - 1, week: { pct: 12, resets: now + WEEK_MS } } } };
  await mod.look(cx, false);
  assert.equal(mod.agy.gemini.week.pct, 42);
  assert.equal(checks, 1);
  now += 240_000;
  await mod.look(cx, false);
  assert.equal(checks, 2);
});

test("the feature switch stops even independent polls and a hidden timer, then restarts once", async () => {
  const options = { agent_usage: false }, state = { "powertools.features": options, "agent-usage.codex": false }, timers = new Set();
  const { mod, cx, settle } = widget(state);
  cx.timer = { every(_ms, fn) { timers.add(fn); return { cancel: () => timers.delete(fn) }; } };
  let release, polls = 0, fallbacks = 0;
  mod.readLimits = () => { polls++; return new Promise(resolve => { release = resolve; }); };
  mod.readClaude = async () => { fallbacks++; };
  mod.start(cx);
  await mod.look(cx, true, true);
  assert.equal(polls, 0);
  assert.equal(timers.size, 0);
  options.agent_usage = true;
  mod.start(cx);
  assert.equal(polls, 1);
  options.agent_usage = false;
  for (const tick of timers) tick(cx);
  assert.equal(timers.size, 0);
  release({ quotas: [{ provider: "claude" }] });
  await settle();
  assert.equal(state[POLL_SOURCES], undefined);
  assert.equal(fallbacks, 0);
  options.agent_usage = true;
  mod.start(cx);
  mod.start(cx);
  assert.equal(timers.size, 1);
  assert.equal(polls, 2);
  release({});
  await settle();
  assert.equal(fallbacks, 1);
});

test("an old manual poll cannot end the new refresh after switching off and back on", async () => {
  const options = {};
  const { mod, cx } = widget({ "powertools.features": options, "agent-usage.codex": false });
  const pending = [];
  mod.readLimits = () => new Promise(resolve => pending.push(resolve));
  mod.readClaude = async () => null;
  const old = mod.look(cx, true, true);
  options.agent_usage = false;
  mod.stop();
  options.agent_usage = true;
  const fresh = mod.look(cx, true, true);
  pending[0]({});
  await old;
  assert.ok(mod.refreshing);
  pending[1]({});
  await fresh;
  assert.ok(!mod.refreshing);
});

test("Claude and Fable keep separate percentages between active online polls", async () => {
  let now = Date.now(), active = false, checks = 0;
  const state = { "agent-usage.codex": false, [CLAUDE_QUOTA_NETWORK]: true };
  const { mod, cx, settle } = widget(state, {
    Date: class extends Date { static now() { return now; } },
    app: () => ({ active }),
    exec: async (_cmd, args) => {
      const limits = { claude: { at: now, week: { pct: 23, resets: now + HOUR_MS } } };
      if (args.includes("--claude-quota-network")) {
        checks++;
        limits.claudeOnline = { at: now, fable: { pct: 67, resets: now + HOUR_MS } };
      }
      return { code: 0, stdout: JSON.stringify({ limits }) };
    },
  });
  await mod.look(cx, true);
  assert.equal(checks, 0);
  active = true;
  await mod.look(cx, false);
  now += 60_000;
  await mod.look(cx, false);
  assert.equal(checks, 1);
  const rows = mod.render(cx);
  assert.deepEqual(rows.map(r => [r.label, r.pct]), [["Claude", 23], ["Fable", 67]]);
  assert.equal(rows[1].agent.split(":")[1], "claude");
  now += 240_000;
  await mod.look(cx, false);
  assert.equal(checks, 2);
  state["agent-usage.claude"] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  assert.equal(checks, 2);
});

test("Codex online is opt-in, local, active-only and independent of the session tail", async () => {
  let now = Date.now(), active = false;
  const state = { "agent-usage.claude": false, "agent-usage.copilot": false };
  const calls = [];
  const { mod, cx, settle } = widget(state, {
    Date: class extends Date { static now() { return now; } },
    app: () => ({ active }),
    exec: async (_cmd, args) => {
      calls.push(args.slice(1).join(" "));
      const codexOnline = { at: now, provider: "codex", source: "CLI", key: "login", week: { pct: 21, resets: now + HOUR_MS } };
      return { code: 0, stdout: JSON.stringify({ limits: args.includes("--codex-quota-network") ? { codexOnline } : {} }) };
    },
  });
  mod.readCodex = async () => null;
  const local = "--limits --no-claude --no-copilot --omp-quotas", online = "--limits --no-claude --no-copilot --codex-quota-network --omp-quotas";
  await mod.look(cx, true);
  state[CODEX_QUOTA_NETWORK] = true;
  mod.render(cx);
  await settle();
  assert.deepEqual(calls.splice(0), [local, local]);
  active = true;
  await mod.look(cx, false);
  assert.equal(mod.render(cx)[0].pct, 21);
  now += 60_000;
  await mod.look(cx, false);
  now += 240_000;
  await mod.look(cx, false);
  await mod.look(cx, true, true);
  assert.deepEqual(calls.splice(0), [online, local, online, online]);
  state[CODEX_QUOTA_NETWORK] = false;
  assert.deepEqual(mod.render(cx), []);
  await settle();
  assert.deepEqual(calls, [local]);
});

test("WSL launches both limits polls with the installed collector and their own flags and deadlines", async () => {
  const calls = [];
  const { mod, cx } = widget({ [AGY_QUOTA_NETWORK]: true, "agent-usage.codex": false, "agent-usage.claude": false }, {
    appHome: () => "D:/Demo App", settings: () => ({ wsl: "Debian" }),
    sh: async (args, opts) => {
      calls.push([[...args.slice(3)], opts.timeout]);
      return { code: 0, stdout: '{"limits":{}}' };
    },
  });
  await mod.look(cx, true);
  const file = "D:\\Demo App\\mods\\agent-usage\\collect.mjs";
  assert.deepEqual(calls, [
    [[file, "--limits", "--no-claude", "--no-codex", "--omp-quotas"], 35_000],
    [[file, "--agy-limits", "--agy-quota-network"], 35_000],
  ]);
});

test("a Mistral check gets time for both sign-ins and the state lock", async () => {
  const calls = [];
  const state = { "agent-usage.mistralQuotaNetwork": true };
  const { mod, cx } = widget(state, { exec: async (_cmd, args, options) => {
    if (args.includes("--limits")) calls.push([args.includes("--mistral-quota-network"), options.timeout]);
    return { code: 0, stdout: '{"limits":{}}' };
  } });
  await mod.look(cx, true);
  state["agent-usage.mistralQuotaNetwork"] = false;
  await mod.look(cx, true);
  // Two attempts and the lock wait can each take 15 s.
  assert.deepEqual(calls.map(([online, timeout]) => [online, timeout > 45_000]), [[true, true], [false, false]]);
});

test("omp's limits ride on the local limits step: on by default, online only by opt-in, never with Agent Usage off", async () => {
  const state = { "agent-usage.claude": false, "agent-usage.codex": false, "agent-usage.copilot": false };
  const calls = [];
  let active = true;
  const { mod, cx } = widget(state, { app: () => ({ active }), exec: async (_cmd, args, options) => {
    calls.push([args.slice(1).join(" "), options.timeout]);
    return { code: 0, stdout: '{"limits":{}}' };
  } });
  const poll = async () => { await mod.look(cx, true, true); return calls.splice(0); };
  assert.deepEqual(await poll(), [["--limits --no-claude --no-codex --no-copilot --omp-quotas", 35_000]]);
  state[OMP_QUOTA_NETWORK] = true;
  assert.deepEqual(await poll(), [["--limits --no-claude --no-codex --no-copilot --omp-quotas --omp-quota-network", 35_000]]);
  // An automatic poll goes online only while Herdr is active; a manual refresh always may.
  active = false;
  await mod.look(cx, true);
  assert.deepEqual(calls.splice(0), [["--limits --no-claude --no-codex --no-copilot --omp-quotas", 35_000]]);
  assert.deepEqual(await poll(), [["--limits --no-claude --no-codex --no-copilot --omp-quotas --omp-quota-network", 35_000]]);
  active = true;
  // The online switch alone reads nothing: it only says how omp reads. Off, omp's files go.
  state[OMP_QUOTAS] = false;
  assert.deepEqual(await poll(), [["--limits --no-claude --no-codex --no-copilot --no-omp-quotas", 20_000]]);
  state[OMP_QUOTAS] = true;
  state["powertools.features"] = { agent_usage: false };
  assert.deepEqual(await poll(), []);
});

test("the poll keeps each built-in reading's account: Claude's from the limits step, Codex's from the last collection", async () => {
  const now = Date.now(), acct = n => String(n).repeat(64);
  const week = { pct: 30, resets: now + WEEK_MS };
  const pi = { provider: "claude", source: "pi", account: "a", acct: acct(1), at: now, week: { pct: 34, resets: now + WEEK_MS } };
  const cli = { provider: "codex", source: "CLI", key: "k", machine: null, acct: acct(2), at: now, week: { pct: 50, resets: now + WEEK_MS } };
  const state = { [OMP_QUOTAS]: false, [CODEX_QUOTA_NETWORK]: true, "agent-usage.codexSources": [cli],
    [dashboard]: { at: now - 1000, codex: { at: now - 1000, week: { ...week, at: now - 1000, windowMs: WEEK_MS }, shorts: [], acct: acct(2) } } };
  const { mod, cx } = widget(state, { exec: async (_cmd, args) => ({ code: 0, stdout: JSON.stringify(args.includes("--limits")
    ? { at: now, quotasAt: now, quotas: [pi], limits: { claude: { at: now, week, acct: acct(1) } } } : {}) }),
    sh: async () => ({ code: 0, stdout: "" }), codexPick, sampledCodexWeek });
  await mod.look(cx, true, true);
  assert.equal(mod.reading.acct, acct(1));
  assert.equal(mod.codex.acct, acct(2));
  // Each source of the same account is its built-in row's reading, with no link.
  const rows = mod.render(cx);
  assert.deepEqual(rows.map(r => [r.agent, r.pct]), [["claude", 34], ["codex", 50]]);
  // Settings sees the poll's account without a dashboard collection of Claude.
  assert.equal(settingsSources(k => state[k]).claude.acct, acct(1));
  // Another login on the statusline: the file stays apart.
  mod.readLimits = async () => ({ at: now + 1, quotasAt: now + 1, quotas: [pi], limits: { claude: { at: now + 1, week, acct: acct(3) } } });
  await mod.look(cx, true, true);
  assert.deepEqual(mod.render(cx).map(r => [r.agent, r.pct]), [["claude", 30], ["codex", 50], [quotaId(pi), 34]]);
  assert.equal(settingsSources(k => state[k]).claude.acct, acct(3));
  // An older collected reading of another account is never given the poll's account.
  state[dashboard] = { ...state[dashboard], claude: { pct: 61, resets: now + WEEK_MS, at: now - 1000, acct: acct(1) } };
  assert.deepEqual(settingsSources(k => state[k]).claude, { acct: acct(3) });
  state[dashboard].claude.acct = acct(3);
  assert.equal(settingsSources(k => state[k]).claude.pct, 61);
});

test("after a Codex login switch the session file's reading is the new login's, never the last collection's account", async () => {
  const now = Date.now(), acct = n => String(n).repeat(64), resets = now + WEEK_MS;
  const line = (at, pct) => JSON.stringify({ timestamp: new Date(at).toISOString(), type: "event_msg",
    payload: { type: "token_count", rate_limits: { primary: { used_percent: pct, window_minutes: 10080, resets_at: resets / 1000 }, secondary: null, limit_id: "codex" } } });
  // Another app's file of account 1, and the last dashboard collection, of account 1 at 80%.
  const file1 = { provider: "codex", source: "omp", account: "a", acct: acct(1), at: now - 500, week: { pct: 81, resets } };
  const collected = { at: now - 3_600_000, codex: { at: now - 3_600_000, week: { pct: 80, resets, at: now - 3_600_000, windowMs: WEEK_MS, samples: [] }, shorts: [], acct: acct(1) } };
  const look = async (login, tail) => {
    const state = { "agent-usage.claude": false, "agent-usage.copilot": false, [dashboard]: collected };
    const { mod, cx } = widget(state, {
      exec: async () => ({ code: 0, stdout: JSON.stringify({ at: now, quotasAt: now, quotas: [file1], limits: {}, ...(login && { codexLogin: login }) }) }),
      home: () => "/fixture", sh: async () => ({ code: 0, stdout: tail + "\n" }), codexLast, codexPick, sampledCodexWeek });
    await mod.look(cx, true, true);
    return { codex: [mod.codex.week.pct, mod.codex.acct], rows: Object.fromEntries(mod.render(cx).map(r => [r.agent, r.pct])) };
  };
  // Signed in to account 2 since two minutes, which replied 5% a minute ago: its reading, under its
  // name. Account 1's file is not merged into it.
  assert.deepEqual(await look({ acct: acct(2), since: now - 120_000 }, line(now - 60_000, 5)),
    { codex: [5, acct(2)], rows: { codex: 5, [quotaId(file1)]: 81 } });
  // The session's reading is from before the switch: account 1's, left out. The collection's stands.
  assert.deepEqual((await look({ acct: acct(2), since: now - 30_000 }, line(now - 60_000, 5))).codex, [80, acct(1)]);
  // No login from the limits step: the session's reading names no account, and the lower one is
  // held against the collection's, as before.
  assert.deepEqual((await look(null, line(now - 60_000, 5))).codex, [80, acct(1)]);
  // A switch to account 2 while the poll runs, and its reply: the session file is read before the
  // login, so the reply is never named for account 1's login.
  let read = false;
  const { mod, cx } = widget({ "agent-usage.claude": false, "agent-usage.copilot": false, [dashboard]: collected }, {
    exec: async () => ({ code: 0, stdout: JSON.stringify({ at: now, quotasAt: now, quotas: [], limits: {},
      codexLogin: read ? { acct: acct(2), since: now - 120_000 } : { acct: acct(1), since: null } }) }),
    home: () => "/fixture", sh: async () => { read = true; return { code: 0, stdout: line(now - 60_000, 5) + "\n" }; }, codexLast, codexPick, sampledCodexWeek });
  await mod.look(cx, true, true);
  assert.deepEqual([mod.codex.week.pct, mod.codex.acct], [5, acct(2)]);
});

test("the cache file alone keeps the collected peak of the same week only for the same account", async () => {
  const now = Date.now(), acct = n => String(n).repeat(64), resets = now + WEEK_MS;
  const state = { [OMP_QUOTAS]: false, [dashboard]: { at: now - 1000, claude: { pct: 60, resets, at: now - 1000, acct: acct(1) } } };
  const { mod, cx } = widget(state, { exec: async () => ({ code: 1, stdout: "" }), sh: async () => ({ code: 0, stdout: "" }) });
  const file = (n) => async () => ({ pct: 10, resets, samples: [], fiveHour: null, at: null, acct: acct(n) });
  mod.readClaude = file(2);
  await mod.look(cx, true, true);
  assert.equal(mod.reading.pct, 10);
  mod.readClaude = file(1);
  await mod.look(cx, true, true);
  assert.equal(mod.reading.pct, 60);
});

test("a hidden Agy or online Copilot reading alone says the limits are hidden, not missing", () => {
  const now = Date.now(), week = { at: now, pct: 75, resets: now + WEEK_MS };
  const off = { "agent-usage.claude": false, "agent-usage.codex": false };
  const agy = { ...off, "agent-usage.copilot": false, [AGY_QUOTA_NETWORK]: true, [HIDDEN_QUOTAS]: { agy: true },
    [dashboard]: { at: now, agy: { gemini: { label: "Agy Gemini", at: now, week } } } };
  const copilot = { ...off, [COPILOT_QUOTA_NETWORK]: true, [HIDDEN_QUOTAS]: { "cli:copilot:": true },
    [dashboard]: { at: now, online: [{ machine: null, at: now, pct: 42, resets: now + WEEK_MS, start: now - WEEK_MS }] } };
  for (const state of [agy, copilot]) {
    const { mod, cx } = widget(state);
    assert.deepEqual(mod.render(cx), []);
    assert.equal(mod.allHidden, true);
  }
});
