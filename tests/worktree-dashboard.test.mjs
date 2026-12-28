import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { load } from "./load.mjs";

const imported = load("mods/onyx-spaces/worktrees.js", ["place", "inside", "parseWorktrees", "dashboardStatus", "goneBranches", "classify", "tilde"]);
function module(file, names, env) {
  const text = readFileSync(new URL(`../mods/onyx-spaces/${file}`, import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  return new Function(...Object.keys(env), `${text}\nreturn { ${names.join(", ")} };`)(...Object.values(env));
}
const exec = promisify(execFile);
const calls = [];
const gitExec = async (program, args, options) => {
  calls.push(args);
  try { return { code: 0, ...await exec(program, args, options) }; }
  catch (e) { return { code: e.code, stdout: e.stdout, stderr: e.stderr }; }
};
const { inventory } = module("cleanup.js", ["inventory"], { ...imported, exec: gitExec, spaces: () => [], panes: () => [] });
const { dashboardRows, compareRows, matchWorktreePR, worktreePRs } = module("dashboard-data.js", ["dashboardRows", "compareRows", "matchWorktreePR", "worktreePRs"], {
  ...imported,
  exec: async (_program, args, opts) => {
    assert.equal(opts.on, "remote");
    if (args[0] === "repo") return { code: 0, stdout: JSON.stringify({ nameWithOwner: "o/r", url: "https://github.example/o/r" }) };
    assert.ok(args.includes("github.example"));
    assert.match(args.at(-1), /headRefName:"topic"/);
    assert.match(args.at(-1), /pullRequest\(number:71\)/);
    return { code: 0, stdout: JSON.stringify({ data: { repository: { w0: { nodes: [own, fork] }, w1: fork } } }) };
  },
});
const { pinGroups, pinKey, readPins, togglePin, watchRows } = module("watchlist.js", ["pinGroups", "pinKey", "readPins", "togglePin", "watchRows"],
  { dashboardRows, compareRows });

// No active Space is needed to use the Watchlist. An in-flight result from a
// pin removed before the read completed must not reappear or make a PR query.
{
  let value;
  const localStorage = { getItem: () => value, setItem: (_k, v) => { value = v; } };
  const first = { path: "/one/task", repo: "/one", branch: "task" };
  const second = { path: "/two/task", repo: "/two", branch: "task", on: "studio" };
  const state = togglePin(localStorage, new Map(), first);
  togglePin(localStorage, state, second);
  const prReads = [], active = [], waits = new Map(), jobs = [];
  let page = "worktrees";
  const { Dashboard } = module("dashboard.js", ["Dashboard"], {
    pinGroups, pinKey, readPins, togglePin, localStorage, place: imported.place,
    layout: () => ({ id: "view", active: page }), spaces: () => [], panes: () => [], window: () => ({ active: true }),
    run: (command, args) => active.push({ command, args }),
    inventory: (folder) => new Promise((resolve) => waits.set(folder, resolve)),
    worktreePRs: async (rows, cwd, on) => {
      prReads.push({ path: rows[0].path, cwd, on });
      return new Map([[cwd, { number: 42, checks: "fail" }]]);
    },
  });
  const cx = { timer: { every() {} }, spawn: (f) => jobs.push(f(cx)), notify() {} };
  const dash = new Dashboard(cx);
  dash.setMode(true, cx);
  dash.pin(first, cx);
  for (const pin of [first, second]) waits.get(pin.repo)({ repo: pin.repo, owners: [pin.path], rows: [{ ...pin, main: false }] });
  await Promise.all(jobs.splice(0));
  dash.tick(cx);
  await Promise.all(jobs.splice(0));
  const watched = watchRows(dash.watchSources, [], [], []);
  assert.deepEqual(watched.map((r) => [r.path, r.pr.number]), [[second.path, 42]]);
  assert.deepEqual(prReads, [{ path: second.path, cwd: second.path, on: "studio" }]);
  dash.openSpace(watched[0], watched[0].on);
  assert.deepEqual(active.at(-1), { command: "space.new", args: { folder: second.path, machine: "studio" } });
  page = "main";
  dash.tick(cx, true);
  assert.equal(jobs.length, 0);
}

const own = { number: 12, headRefName: "topic", headRefOid: "abc", headRepository: { nameWithOwner: "o/r" }, state: "MERGED" };
const fork = { number: 71, headRefName: "topic", headRefOid: "def", headRepository: { nameWithOwner: "fork/r" }, state: "OPEN",
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } };
assert.equal(matchWorktreePR({ branch: "topic", head: "abc" }, [fork, own], "o/r").number, 12);
assert.equal(matchWorktreePR({ branch: "topic", head: "def" }, [fork, own], "o/r").checks, "fail");
assert.equal(matchWorktreePR({ branch: "topic", head: "local" }, [fork], "o/r"), null);
assert.equal(matchWorktreePR({ branch: null, head: "local" }, [fork], "o/r"), null);
const prs = await worktreePRs([{ branch: "topic", head: "abc", path: "/repo" }, { branch: null, head: "def", path: "/pr-71" }], "/repo", "remote", () => true);
assert.equal(prs.get("/pr-71").host, "github.example");
assert.equal(prs.get("/pr-71").key, "github.example/o/r#71");
assert.equal(prs.get("/repo").state, "MERGED");

const temp = await realpath(await mkdtemp(join(tmpdir(), "onyx-worktrees-")));
try {
  const root = join(temp, "repo"), child = join(root, "nested checkout\nname"), missing = join(temp, "missing"), finished = join(temp, "finished");
  const git = (cwd, ...args) => exec("git", args, { cwd });
  await git(temp, "init", "-q", "-b", "main", root);
  // Ignore the test's nested checkout, not the same-name file that will overlap.
  await writeFile(join(root, ".git", "info", "exclude"), "nested checkout*\n");
  const file = "same file\nwith newline.txt";
  await writeFile(join(root, file), "base\n");
  await git(root, "add", "--", file);
  await git(root, "-c", "user.name=Dashboard", "-c", "user.email=dashboard@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  await git(root, "worktree", "add", "-qb", "topic", child);
  const base = (await git(root, "rev-parse", "HEAD")).stdout.trim();
  const detached = join(temp, "detached");
  await git(root, "worktree", "add", "--detach", detached, base);
  await git(root, "config", "remote.origin.url", join(temp, "not-fetched"));
  await git(root, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  await git(root, "update-ref", "refs/remotes/origin/topic", base);
  await git(root, "branch", "--set-upstream-to=origin/topic", "topic");
  await git(root, "update-ref", "refs/remotes/origin/main", base);
  await git(root, "branch", "--set-upstream-to=origin/main", "main");
  await git(root, "worktree", "add", "-qb", "gone", missing);
  await rm(missing, { recursive: true });
  await git(root, "worktree", "add", "-qb", "shipped", finished);
  await git(finished, "-c", "user.name=Dashboard", "-c", "user.email=dashboard@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "ship");
  await git(root, "merge", "--ff-only", "shipped");
  // The cleanup base is intentionally different from main's tracking branch.
  await git(root, "update-ref", "refs/remotes/origin/stable", "main");
  await git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/stable");
  await git(root, "config", "--local", "status.showUntrackedFiles", "no");
  await writeFile(join(finished, "scratch.txt"), "untracked work\n");
  await writeFile(join(root, file), "main edit\n");
  await writeFile(join(child, file), "worktree edit\n");
  await git(child, "add", "--", file);
  await writeFile(join(child, "untracked.txt"), "new\n");
  const { rows } = await inventory(child, undefined, { dashboard: true });
  const spaces = [{ id: "local", active: true, folder: root, tabs: [{ id: "tab" }] }, { id: "remote", machine: "other", folder: root, tabs: [] }];
  const panes = [{ pane: "provider", cwd: child, tab: "tab" }];
  const agents = [{ address: "here", space: "local", pane: "provider", status: "blocked" }, { address: "elsewhere", space: "remote", status: "working" }];
  const byPath = Object.fromEntries(dashboardRows(rows, spaces, panes, agents, undefined, new Map()).map((r) => [r.path, r]));
  assert.deepEqual(byPath[root].files, [file]);
  assert.deepEqual(byPath[child].files, [file, "untracked.txt"]);
  assert.deepEqual(byPath[root].agents, []);
  assert.deepEqual(byPath[child].agents.map((a) => a.address), ["here"]);
  assert.deepEqual(byPath[child].overlap.map((o) => o.file), [file]);
  assert.equal(byPath[child].attention, true);
  assert.equal(byPath[missing].prunable, true);
  assert.equal(byPath[missing].files, undefined);
  assert.deepEqual(byPath[finished].files, ["scratch.txt"]);
  assert.deepEqual(byPath[root].sync, { kind: "tracking", upstream: "origin/main", ahead: 1, behind: 0 });
  assert.deepEqual(byPath[child].sync, { kind: "tracking", upstream: "origin/topic", ahead: 0, behind: 0 });
  assert.deepEqual(byPath[finished].sync, { kind: "untracked" });
  assert.deepEqual(byPath[detached].sync, { kind: "detached" });
  assert.equal(byPath[missing].sync, undefined);
  const cleanup = (await inventory(child, undefined)).rows;
  assert.equal(cleanup.some((w) => w.path === root), false);
  assert.equal(cleanup.find((w) => w.path === child).preselect, false);
  assert.equal(cleanup.find((w) => w.path === missing).preselect, true);
  const shipped = cleanup.find((w) => w.path === finished);
  assert.equal(shipped.reason, "merged");
  assert.equal(shipped.dirty, true);
  assert.equal(shipped.preselect, false);
  const before = calls.length;
  assert.equal(await inventory(root, undefined, { dashboard: true, current: () => false }), null);
  assert.equal(calls.slice(before).some((args) => args.includes("status")), false);

  // The watchlist groups pins by repository and host, polling only pinned paths.
  const other = join(temp, "other");
  await git(temp, "init", "-q", "-b", "main", other);
  await git(other, "-c", "user.name=Dashboard", "-c", "user.email=dashboard@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "base");
  await writeFile(join(other, file), "independent change\n");
  // Delete the Git record without touching the locally saved pin.
  await git(root, "worktree", "prune", "--expire=now");
  let saved = "invalid JSON";
  const storage = { getItem: () => saved, setItem: (_k, value) => { saved = value; } };
  let pins = readPins(storage);
  assert.equal(pins.size, 0);
  const mainPin = { path: root, repo: root, branch: "main" };
  const remotePin = { ...mainPin, on: "disconnected" };
  const otherPin = { path: other, repo: other, branch: "main" };
  const missingPin = { path: missing, repo: root, branch: "gone" };
  for (const pin of [mainPin, remotePin, otherPin, missingPin]) pins = togglePin(storage, pins, pin);
  const groups = pinGroups(readPins(storage));
  assert.equal(groups.size, 3);
  for (const group of groups.values()) {
    group.prs = new Map();
    if (group.on) { group.gitError = "Host not connected"; continue; }
    const beforePoll = calls.length;
    group.data = await inventory(group.folder, group.on, { dashboard: true, watch: group.pins });
    assert.equal(calls.slice(beforePoll).filter((args) => args.includes("status")).length, 1);
    if (group.folder === other) group.prs.set(other, { number: 99, checks: "fail" });
  }
  const watched = watchRows(groups, spaces, panes, agents);
  assert.equal(watched[0].path, other); // known CI failures outrank missing/unavailable pins
  assert.equal(watched[0].pr.number, 99);
  assert.deepEqual(watched[0].overlap, []); // same filename in another repo is unrelated
  const watchedByKey = new Map(watched.map((r) => [pinKey(r), r]));
  assert.deepEqual(watchedByKey.get(pinKey(mainPin)).agents, []); // agent is in the unpinned nested checkout
  assert.equal(watchedByKey.get(pinKey(missingPin)).prunable, true);
  assert.equal(watchedByKey.get(pinKey(remotePin)).unavailable, true);
  assert.equal(watchedByKey.get(pinKey(remotePin)).pr, null);
  assert.deepEqual(watchedByKey.get(pinKey(mainPin)).sync, byPath[root].sync);
  assert.deepEqual(watched[0].sync, { kind: "untracked" });
  assert.equal(watchedByKey.get(pinKey(remotePin)).sync, undefined);
  pins = togglePin(storage, readPins(storage), remotePin);
  assert.equal(readPins(storage).has(pinKey(mainPin)), true);
  assert.equal(readPins(storage).has(pinKey(remotePin)), false);
  assert.equal(pins.size, 3);
  await assert.rejects(inventory(join(root, ".git"), undefined, { dashboard: true, watch: new Map([[root, mainPin]]) }),
    /pinned repository is no longer at this path/);

  // Moving local tracking refs updates the comparison without any network.
  const topic = new Map([[child, { path: child }]]);
  const syncTopic = async () => (await inventory(root, undefined, { dashboard: true, watch: topic })).rows[0].sync;
  await git(root, "update-ref", "refs/remotes/origin/topic", "main");
  assert.deepEqual(await syncTopic(), { kind: "tracking", upstream: "origin/topic", ahead: 0, behind: 1 });
  await git(child, "-c", "user.name=Dashboard", "-c", "user.email=dashboard@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "parallel");
  assert.deepEqual(await syncTopic(), { kind: "tracking", upstream: "origin/topic", ahead: 1, behind: 1 });
  await git(root, "update-ref", "-d", "refs/remotes/origin/topic");
  assert.deepEqual(await syncTopic(), { kind: "gone", upstream: "origin/topic" });

  await git(root, "add", "--", file);
  await git(root, "-c", "user.name=Dashboard", "-c", "user.email=dashboard@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "main edit");
  await assert.rejects(git(child, "-c", "user.name=Dashboard", "-c", "user.email=dashboard@example.invalid", "merge", "--no-edit", "main"),
    (e) => e.code === 1 && e.stdout.includes("CONFLICT"));
  const conflicted = (await inventory(root, undefined, { dashboard: true, watch: topic })).rows[0];
  assert.deepEqual(conflicted.files, [file, "untracked.txt"]);
  assert.equal(conflicted.dirty, true);
} finally { await rm(temp, { recursive: true, force: true }); }
console.log("worktree dashboard: all checks passed");
