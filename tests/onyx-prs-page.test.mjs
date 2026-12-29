// node tests/onyx-prs-page.test.mjs — runs the Pull requests page's own methods against a stubbed Herdr and `gh`:
// refreshing the open PR, where agents may start, and sending a review once.
import assert from "assert";
import fs from "fs";
import { load } from "./load.mjs";

const read = (f) => fs.readFileSync(new URL(`../mods/onyx-prs/${f}`, import.meta.url), "utf8");
const src = read("main.js");
// What main.js imports from its own modules, by name.
const own = {};
for (const [, names, file] of src.matchAll(/^import \{ (.+) \} from "\.\/(.+)";$/gm)) {
  Object.assign(own, load(`mods/onyx-prs/${file}`, names.split(", ")));
}

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const listed = (n) => ({ number: n, title: `t${n}`, url: "u", state: "OPEN", isDraft: false, merged: false, additions: 1, deletions: 1, changedFiles: 1,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", author: { login: "me" }, repository: { nameWithOwner: "o/r" } });

// A page with one PR (o/r#7) open. `gh` state lives in `w`; `clicks` holds the last drawn handlers by element id.
async function page({ spaceRepos = {} } = {}) {
  const w = { calls: [], ran: [], clip: null, shown: true, head: "sha1", checkoutHead: "sha1", check: "FAILURE", viewFails: false, reviewGate: null, clicks: {} };
  const ok = (stdout) => ({ code: 0, stdout, stderr: "" });
  const exec = async (cmd, args, opts = {}) => {
    const line = [cmd, ...args].join(" ");
    w.calls.push(line);
    if (line.startsWith("gh api graphql")) return ok(JSON.stringify({ data: { a: { issueCount: 1, nodes: [listed(7)] }, r: null, m: null } }));
    if (line.startsWith("gh pr view")) return w.viewFails ? { code: 1, stdout: "", stderr: "offline" } : ok(JSON.stringify({
      headRefName: "feat", baseRefName: "main", headRefOid: w.head, body: "",
      statusCheckRollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: w.check, detailsUrl: "https://github.com/o/r/actions/runs/1/job/2" }] }));
    if (line.startsWith("gh pr diff")) return ok(`diff --git a/x b/x\n@@ -1 +1 @@\n+${w.head}\n${w.extraDiff ?? ""}`);
    if (line.startsWith("gh run view")) return ok("boom");
    if (line === "git rev-parse HEAD") return ok(w.checkoutHead + "\n");
    if (line === "git symbolic-ref --short HEAD") return ok("feat\n");
    if (line === "git rev-parse --show-toplevel") return ok(opts.cwd + "\n");
    if (line.startsWith("gh repo view")) return spaceRepos[opts.cwd] ? ok(spaceRepos[opts.cwd]) : { code: 1, stdout: "", stderr: "no repo" };
    if (line.startsWith("gh pr review")) { await w.reviewGate; return ok(""); }
    return ok("{}");
  };
  const element = () => {
    let id = null;
    const el = new Proxy({}, { get: (_t, name) => (...a) => {
      if (name === "id") { id = a[0]; delete w.clicks[id]; }
      if (name === "on_click") w.clicks[id] = a[0];
      if (name === "when" && a[0]) a[1](el);
      return el;
    } });
    return el;
  };
  const folders = Object.keys(spaceRepos);
  const spaces = folders.map((folder, i) => ({ id: `s${i}`, folder, tabs: [], active: i === 0 }));
  const inputs = [];
  const store = new Map();
  const env = {
    ...own, exec, View: class {}, div: element, svg: element, h_flex: element, v_flex: element,
    Input: { new: element }, TextView: {}, Scrollbar: {}, v_virtual_list: element,
    InputState: { new: () => { let v = ""; const on = []; const s = { value: () => v, set_value: (x) => { v = x; }, on: (_e, f) => on.push(f), type: (x) => { v = x; on.forEach((f) => f({}, cx)); } }; inputs.push(s); return s; } },
    VirtualListScrollHandle: { new: () => ({}) },
    spaces: () => spaces, panes: () => [], focused: () => ({ space: "s0", cwd: folders[0] }), agents: () => [{ space: "s0", address: "other" }],
    knownAgents: async () => [{ key: "claude", installed: true, run: ["claude"] }],
    layout: () => ({ id: "view", active: w.shown ? "prs" : "main" }), theme: () => ({}), props: () => ({}),
    shared: (key) => store.get(`shared:${key}`), setShared: (key, value) => store.set(`shared:${key}`, value),
    run: (name, arg) => w.ran.push([name, arg]), window: () => ({ active: true }), readTextFile: async () => null, appHome: () => "", home: () => "/h",
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  };
  const cx = { notify() {}, spawn: (f) => { f(cx); }, timer: { every() {}, after() {} }, write_to_clipboard: (s) => { w.clip = s; } };
  const body = src.replace(/^import .*$/gm, "").replace(/^export (default )?/gm, "");
  const Prs = new Function(...Object.keys(env), `${body}\nreturn Prs;`)(...Object.values(env));
  const p = new Prs();
  p.init({}, cx);
  await flush();
  assert.equal(p.sel?.key, "o/r#7");
  const count = (start) => w.calls.filter((c) => c.startsWith(start)).length;
  const started = () => w.ran.filter(([name]) => name === "tab.new").map(([, arg]) => arg);
  return { w, p, cx, count, started, note: inputs[1], link: (value) => env.setShared("onyx-prs.open-worktree", value) };
}

// A worktree link can open a PR outside the inbox. A list reload and repeated
// ticks must not replace it or start another agent.
{
  const { w, p, cx, started, link } = await page({ spaceRepos: { "/main": "o/r", "/wt": "o/r" } });
  const pr = { ...p.sel, key: "o/r#19", number: 19 };
  const target = { id: "s1", on: null, cwd: "/wt", branch: "feat" };
  link({ at: Date.now(), pr, target, fix: true });
  p.openWorktreeLink(cx); p.openWorktreeLink(cx);
  await flush();
  assert.equal(p.sel.key, "o/r#19");
  assert.deepEqual(started().map(({ space, folder }) => [space, folder]), [["s1", "/wt"]]);
  p.load(cx);
  await flush();
  assert.equal(p.sel.key, "o/r#19");
  w.checkoutHead = "older-head";
  link({ at: Date.now(), pr, target, fix: true });
  p.openWorktreeLink(cx);
  await flush();
  assert.equal(started().length, 1);
  assert.match(p.note, /isn’t on this PR’s current head/);
  w.checkoutHead = w.head; w.check = "SUCCESS";
  link({ at: Date.now(), pr, target, fix: true });
  p.openWorktreeLink(cx);
  await flush();
  assert.equal(started().length, 1);
  assert.equal(p.note, "No failing checks.");
}

// Reopening remembers progress; a push clears only the changed file.
{
  const { w, p, cx } = await page();
  w.extraDiff = "diff --git a/y b/y\n@@ -1 +1 @@\n+unchanged\n";
  p.setTab("code", cx); await flush();
  p.toggleViewed(0, p.diff, cx);
  p.toggleViewed(1, p.diff, cx);
  p.pick(p.sel, cx); await flush();
  p.setTab("code", cx); await flush();
  assert.deepEqual([...p.diff.viewed], ["x", "y"]);
  const old = p.diff;
  w.head = "new";
  p.load(cx); await flush();
  assert.deepEqual([...p.diff.viewed], ["y"]);
  p.toggleViewed(0, old, cx);
  assert.deepEqual([...p.diff.viewed], ["y"]);
  let scrolled;
  p.dscroll.viewport_size = () => ({ height: 300 });
  p.dscroll.offset = () => ({ y: 100 });
  p.dscroll.scroll_to_item = (i) => { scrolled = i; };
  p.codeFile = 1;
  p.nextUnviewed(p.diff, cx);
  assert.deepEqual([p.codeFile, scrolled], [0, 0]);
  p.toggleViewed(1, p.diff, cx);
  assert.equal(p.diff.viewed.size, 0);
}

// ── Refresh reads the open PR again and keeps the tab and a half-written note.
{
  const { w, p, cx, count } = await page();
  p.setTab("code", cx); await flush();
  assert.ok(p.diff.raw.includes("+sha1"));
  p.reviewAction("comment", cx);
  w.check = "SUCCESS";
  p.load(cx); await flush();
  assert.equal(p.detail.checks[0].outcome, "pass");
  assert.equal(count("gh pr diff"), 1);                          // same head: the diff isn't read again
  w.head = "sha2";
  p.load(cx, { quiet: true }); await flush();
  assert.ok(p.diff.raw.includes("+sha2") && !p.diff.stale);      // a push: it is
  assert.deepStrictEqual([p.tab, p.compose], ["code", "comment"]);

  // Pushed to while another tab shows: the diff waits until the Code tab opens.
  p.setTab("summary", cx);
  w.head = "sha3";
  p.load(cx); await flush();
  assert.equal(count("gh pr diff"), 2);
  p.setTab("code", cx); await flush();
  assert.ok(p.diff.raw.includes("+sha3"));

  // A failed refresh keeps what is on screen.
  w.viewFails = true;
  p.load(cx); await flush();
  assert.equal(p.detail.checks[0].outcome, "pass");
  assert.ok(p.note.includes("offline"));

  // Hidden: only the list reloads, and the open PR is marked to be read when the page shows again.
  w.viewFails = false; w.shown = false;
  const views = count("gh pr view");
  p.load(cx, { quiet: true }); await flush();
  assert.equal(count("gh pr view"), views);
  assert.equal(p.detailStale, true);
}

// ── Fix CI goes by the checks as they are now.
{
  const { w, p, cx, started } = await page({ spaceRepos: { "/r": "o/r" } });
  w.check = "SUCCESS";
  p.fixCI(cx); await flush();
  assert.equal(started().length, 0);
  assert.equal(p.note, "No failing checks.");
}

// ── Agents that commit and push start only in the PR's repo; a read-only review may start elsewhere.
{
  const { w, p, cx, started } = await page({ spaceRepos: { "/other": "o/other" } });
  p.fixCI(cx); await flush();
  assert.deepStrictEqual(w.ran, []);                             // no tab, and no agent of another repo focused
  assert.ok(w.clip.includes("Fix the failing CI on"));
  assert.ok(p.noteErr && p.note.includes("No space is o/r"));
  p.askAgent(cx); await flush();
  assert.equal(started()[0].space, "s0");
}
{
  const { p, cx, started } = await page({ spaceRepos: { "/other": "o/other", "/r": "o/r" } });
  p.fixCI(cx); await flush();
  assert.deepStrictEqual([started()[0].space, started()[0].folder], ["s1", "/r"]);
}

// ── A review is sent once however often it is clicked, and Send waits for text.
{
  const { w, p, cx, count, note } = await page();
  let open;
  w.reviewGate = new Promise((r) => { open = r; });
  p.reviewAction("approve", cx); p.reviewAction("approve", cx); await flush();
  assert.equal(count("gh pr review"), 1);
  open(); await flush();
  assert.equal(p.busy.review, null);

  p.reviewAction("comment", cx);
  p.composeBar({});
  assert.equal(w.clicks["compose-send"], undefined);             // empty: nothing to click
  note.type("  ");
  p.composeBar({});
  assert.equal(w.clicks["compose-send"], undefined);
  await p.doReview("comment", "", cx);
  assert.equal(count("gh pr review"), 1);
  note.type("nice");
  p.composeBar({});
  const send = w.clicks["compose-send"];
  send({}, cx); send({}, cx); await flush();
  assert.equal(count("gh pr review"), 2);
  assert.ok(w.calls.some((c) => c.endsWith("--comment -b nice")));
  assert.equal(p.compose, null);                                 // the note closes once it is sent
}
console.log("onyx-prs-page: all checks passed");
