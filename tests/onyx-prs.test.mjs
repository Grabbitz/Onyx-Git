// node tests/onyx-prs.test.mjs — checks the pure parts of the Pull requests page: list/detail/diff parsing, search, sort,
// gh accounts and bindings, the agent prompts (Fix CI, Address reviews, Send diff) and PR worktree paths.
import assert from "assert";
import { load } from "./load.mjs";
const { parseList, parseDetail, matches, sortPRs, ago, rollup, findListed, openAfterLoad, why, reviewArgs } = load("mods/onyx-prs/main.js",
  ["parseList", "parseDetail", "matches", "sortPRs", "ago", "rollup", "findListed", "openAfterLoad", "why", "reviewArgs"],
  { from: "// ── pure helpers", to: "// ── the view" });
const { parseDiff, filePaths, splitDiff, visibleRows, diffOutdated, carryFiles, langOf, tokens } = load("mods/onyx-prs/diff.js",
  ["parseDiff", "filePaths", "splitDiff", "visibleRows", "diffOutdated", "carryFiles", "langOf", "tokens"]);
const { actionsIds, tailLog, parseThreads, ciPrompt, reviewPrompt, diffPrompt, askPrompt, PROMPT_MAX } = load("mods/onyx-prs/agentic.js",
  ["actionsIds", "tailLog", "parseThreads", "ciPrompt", "reviewPrompt", "diffPrompt", "askPrompt", "PROMPT_MAX"]);
const { parseAccounts, activeLogin, boundMismatch, bindRepo } = load("mods/onyx-prs/accounts.js",
  ["parseAccounts", "activeLogin", "boundMismatch", "bindRepo"]);
const { worktreeRoot, repoName, prWorktreePath } = load("mods/onyx-prs/worktree.js", ["worktreeRoot", "repoName", "prWorktreePath"]);

const node = (n, o = {}) => ({ number: n, title: `t${n}`, url: "u", state: "OPEN", isDraft: false, merged: false, additions: n, deletions: 1,
  changedFiles: 2, createdAt: `2026-01-0${n}T00:00:00Z`, updatedAt: `2026-02-0${n}T00:00:00Z`, author: { login: "me" },
  repository: { nameWithOwner: "o/r" }, labels: { nodes: [{ name: "Bug" }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] }, ...o });
const list = parseList(JSON.stringify({ data: {
  a: { issueCount: 99, nodes: [node(1), node(2, { merged: true, state: "CLOSED" }), node(3, { commits: { nodes: [] } }), {}] },
  r: { issueCount: 2, nodes: [node(9, { title: "review-me" })] },
  m: { issueCount: 1, nodes: [node(7, { title: "assigned" })] } } }));
assert.equal(list.authored.count, 99);
assert.equal(list.authored.prs.length, 3);                       // the empty node is dropped
assert.equal(list.authored.prs[1].state, "MERGED");              // merged beats CLOSED
assert.equal(list.authored.prs[0].checks, "pass");
assert.equal(list.authored.prs[2].checks, null);
assert.equal(list.review.count, 2);
assert.equal(list.assigned.prs[0].number, 7);

const prs = list.authored.prs;
assert.ok(matches(prs[0], "T1 me"));
assert.ok(matches(prs[0], "label:bug"));
assert.ok(!matches(prs[0], "label:feature"));
assert.ok(!matches(prs[0], "nope"));
assert.deepStrictEqual(sortPRs(prs, "updated").map((p) => p.number), [3, 2, 1]);
assert.deepStrictEqual(sortPRs(prs, "size").map((p) => p.number), [3, 2, 1]);

// Failing checks float above the chosen sort.
const mixed = [
  { number: 1, add: 1, del: 0, created: 1, updated: 1, checks: "pass" },
  { number: 2, add: 9, del: 0, created: 9, updated: 9, checks: "fail" },
  { number: 3, add: 5, del: 0, created: 5, updated: 5, checks: null },
];
assert.deepStrictEqual(sortPRs(mixed, "updated").map((p) => p.number), [2, 3, 1]);
assert.equal(rollup("FAILURE"), "fail");

const d = parseDetail(JSON.stringify({
  body: "hi", headRefName: "f", baseRefName: "main", author: { login: "me" }, additions: 5, deletions: 1, changedFiles: 1,
  files: [{ path: "src/a.ts" }, { path: "src/b.ts" }],
  reviewRequests: [{ login: "bob" }, { login: "amy" }], latestReviews: [{ author: { login: "amy" }, state: "APPROVED" }],
  labels: [{ name: "x", color: "fff" }], mergedAt: "2026-03-01T00:00:00Z",
  comments: [{ author: { login: "me" }, body: "c", createdAt: "2026-02-01T00:00:00Z" }],
  reviews: [{ author: { login: "amy" }, state: "APPROVED", body: "", submittedAt: "2026-02-02T00:00:00Z" }],
  commits: [{ messageHeadline: "fix", committedDate: "2026-01-01T00:00:00Z", authors: [{ login: "me" }] }],
  statusCheckRollup: [
    { __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "b", status: "IN_PROGRESS" },
    { __typename: "CheckRun", name: "c", status: "COMPLETED", conclusion: "FAILURE" },
    { __typename: "StatusContext", context: "d", state: "SUCCESS" }] }));
assert.deepStrictEqual(d.reviewers, [{ name: "bob", state: "PENDING" }, { name: "amy", state: "APPROVED" }]);
assert.deepStrictEqual(d.checks.map((c) => c.outcome), ["pass", "pending", "fail", "pass"]);
assert.deepStrictEqual(d.timeline.map((e) => e.kind), ["commit", "comment", "review", "merged"]);
assert.deepStrictEqual(d.paths, ["src/a.ts", "src/b.ts"]);

const rows = parseDiff("diff --git a/x.js b/x.js\nindex 1..2 100644\n--- a/x.js\n+++ b/x.js\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n\\ No newline\n");
assert.deepStrictEqual(rows.map((r) => r.t), ["file", "hunk", "ctx", "del", "add"]);   // header lines and "\ No newline" are skipped
assert.equal(rows[0].path, "x.js");
assert.deepStrictEqual(filePaths(rows), ["x.js"]);
const big = parseDiff("diff --git a/a b/a\n@@ -1 +1 @@\n" + "+x\n".repeat(6000));
assert.equal(big.length, 5001);
assert.equal(big[5000].t, "note");                                // the cut says so

// Line numbers follow the hunk header; the +/-/space prefix is dropped; per-file counts.
const two = "diff --git a/src/a.ts b/src/a.ts\nindex 1..2\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,3 +10,3 @@ fn x\n keep\n-gone\n+came\n tail\n" +
  "diff --git a/img.png b/img.png\nBinary files a/img.png and b/img.png differ\n";
const tr = parseDiff(two);
assert.deepStrictEqual(tr.filter((r) => r.t !== "file" && r.t !== "hunk").map((r) => [r.t, r.text, r.o, r.n]),
  [["ctx", "keep", 10, 10], ["del", "gone", 11, null], ["add", "came", null, 11], ["ctx", "tail", 12, 12], ["note", "Binary file changed", undefined, undefined]]);
assert.deepStrictEqual(tr.filter((r) => r.t === "file").map((r) => [r.path, r.file, r.add, r.del]), [["src/a.ts", 0, 1, 1], ["img.png", 1, 0, 0]]);
// Folding a file keeps its header and hides its body.
assert.deepStrictEqual(visibleRows(tr, new Set([0])).map((r) => r.t), ["file", "file", "note"]);
assert.equal(visibleRows(tr, new Set()), tr);
// splitDiff keeps each file's whole text (for Send file), indexed like parseDiff's `file`.
const parts = splitDiff(two);
assert.deepStrictEqual(parts.map((p) => [p.path, p.add, p.del]), [["src/a.ts", 1, 1], ["img.png", 0, 0]]);
assert.ok(parts[0].text.startsWith("diff --git a/src/a.ts") && parts[0].text.includes("+came") && !parts[0].text.includes("img.png"));

// Syntax tokens: keywords, strings, numbers, comments; plain text for unknown languages.
assert.equal(langOf("src/a.tsx"), "c");
assert.equal(langOf("Makefile"), "hash");
assert.equal(langOf("README.md"), null);
const toks = tokens('const s = "a // b"; // note 42', "c");
assert.deepStrictEqual(toks.filter((k) => k.k !== "txt").map((k) => [k.k, k.s]), [["kw", "const"], ["str", '"a // b"'], ["com", "// note 42"]]);
assert.equal(toks.map((k) => k.s).join(""), 'const s = "a // b"; // note 42');   // nothing lost
assert.deepStrictEqual(tokens("x = 1 # n", "hash").map((k) => k.k), ["txt", "num", "txt", "com"]);
assert.deepStrictEqual(tokens("whatever", null), [{ k: "txt", s: "whatever" }]);

assert.equal(ago(Date.now() - 22 * 3600e3), "22h ago");

// A search or hidden draft filters groups(), but the open PR is still in the buckets.
const buckets = {
  review: { prs: [{ key: "o/r#9", draft: false }] },
  assigned: { prs: [] },
  authored: { prs: [{ key: "o/r#1", draft: true }, { key: "o/r#2", draft: false }] },
};
assert.equal(findListed(buckets, "o/r#1").draft, true);
assert.equal(findListed(buckets, "missing"), null);
assert.deepStrictEqual(openAfterLoad(true, "o/r#1", buckets, "o/r#9"), { op: "keep", key: "o/r#1" });
assert.deepStrictEqual(openAfterLoad(true, "gone", buckets, "o/r#9"), { op: "leave" });
assert.deepStrictEqual(openAfterLoad(true, null, buckets, "o/r#9"), { op: "leave" });
assert.deepStrictEqual(openAfterLoad(false, "o/r#1", buckets, "o/r#9"), { op: "keep", key: "o/r#1" });
assert.deepStrictEqual(openAfterLoad(false, "gone", buckets, "o/r#9"), { op: "pick", key: "o/r#9" });
assert.deepStrictEqual(openAfterLoad(false, "gone", buckets, null), { op: "clear" });
assert.deepStrictEqual(openAfterLoad(false, null, buckets, "o/r#9"), { op: "pick", key: "o/r#9" });
assert.equal(why({ code: 4, stderr: "warn\nHTTP 404: Not Found\n" }), "HTTP 404: Not Found");
assert.equal(why({ code: 4, stderr: "" }), "exit 4");

// ── Reviews: a comment or change request without text is never sent.
const target = { repo: "o/r", number: 7 };
assert.deepStrictEqual(reviewArgs(target, "approve", ""), ["pr", "review", "7", "-R", "o/r", "--approve"]);
assert.equal(reviewArgs(target, "comment", " \n"), null);
assert.equal(reviewArgs(target, "changes", ""), null);
assert.deepStrictEqual(reviewArgs(target, "comment", " hi ").slice(-3), ["--comment", "-b", "hi"]);
assert.deepStrictEqual(reviewArgs(target, "changes", "no").slice(-3), ["--request-changes", "-b", "no"]);

// ── A new head or base outdates the diff; the picked file and folds follow their paths.
assert.equal(parseDetail('{"headRefOid":"abc","baseRefName":"main"}').rev, "abc:main");
assert.equal(diffOutdated({ rev: "a:main" }, "b:main"), true);
assert.equal(diffOutdated({ rev: "a:main" }, "a:main"), false);
assert.equal(diffOutdated({ loading: true, rev: null }, "a:main"), false);
assert.equal(diffOutdated({ rev: null }, "a:main"), true);
assert.equal(diffOutdated(null, "a:main"), false);
const files = (...paths) => paths.map((path) => ({ path }));
assert.deepStrictEqual(carryFiles(files("a", "b", "c"), files("new", "b", "a"), 1, new Set([0, 2])), { picked: 1, collapsed: new Set([2]) });
assert.deepStrictEqual(carryFiles(undefined, files("a"), null, new Set()), { picked: null, collapsed: new Set() });

// ── gh accounts: JSON (gh ≥ 2.60) and the older text form; repo bindings.
const accts = parseAccounts(JSON.stringify({ hosts: { "github.com": [
  { state: "success", active: true, host: "github.com", login: "work" },
  { state: "error", active: false, host: "github.com", login: "old" },
  { state: "success", active: false, host: "github.com", login: "me" }] } }));
assert.deepStrictEqual(accts.map((x) => [x.login, x.active, x.ok]), [["work", true, true], ["old", false, false], ["me", false, true]]);
assert.equal(activeLogin(accts), "work");
const text = parseAccounts("github.com\n  ✓ Logged in to github.com account work (keyring)\n  - Active account: true\n" +
  "  ✓ Logged in to github.com account me (keyring)\n  - Active account: false\n  X Failed to log in to ghe.co account x (keyring)\n");
assert.deepStrictEqual(text.map((x) => [x.host, x.login, x.active, x.ok]), [["github.com", "work", true, true], ["github.com", "me", false, true], ["ghe.co", "x", false, false]]);
assert.deepStrictEqual(parseAccounts(""), []);
let binds = bindRepo({}, "Org/Repo", "me");
assert.deepStrictEqual(binds, { "org/repo": { login: "me", host: "github.com" } });
assert.equal(boundMismatch(binds, "org/REPO", "work"), "me");      // wrong account: say who it should be
assert.equal(boundMismatch(binds, "org/repo", "Me"), null);        // logins compare case-blind
assert.equal(boundMismatch(binds, "other/repo", "work"), null);    // unbound repos never block
binds = bindRepo(binds, "org/repo", null);
assert.deepStrictEqual(binds, {});

// ── Fix CI: Actions ids, log tails, the prompt.
assert.deepStrictEqual(actionsIds("https://github.com/o/r/actions/runs/123/job/456"), { run: "123", job: "456" });
assert.deepStrictEqual(actionsIds("https://github.com/o/r/actions/runs/123"), { run: "123", job: null });
assert.equal(actionsIds("https://ci.example.com/build/9"), null);
const log = Array.from({ length: 100 }, (_v, i) => `test\tRun tests\t2026-01-01T00:00:0${i % 10}.1234567Z \x1b[31mline ${i}\x1b[0m`).join("\n") + "\n\n";
const tail = tailLog(log, 5).split("\n");
assert.deepStrictEqual(tail, ["…", "line 95", "line 96", "line 97", "line 98", "line 99"]);   // prefix, timestamp, colour gone
// Real Actions logs: end at the last ##[error], drop the cleanup after it, GitHub's literal "^[" colour codes and bookkeeping.
const real = ["j\ts\t##[group]Run make", "j\ts\t^[[36;1mmake^[[0m", "j\ts\t##[endgroup]", "j\ts\tError: failed to fetch remote image",
  "j\ts\t##[error]Process completed with exit code 1.", "j\ts\tPost job cleanup.", "j\ts\t##[end-action id=x]", "j\ts\tRemoving credentials"].join("\n");
assert.deepStrictEqual(tailLog(real, 3).split("\n"), ["…", "make", "Error: failed to fetch remote image", "##[error]Process completed with exit code 1."]);
const pr = { repo: "o/r", number: 7, title: "Fix it", url: "https://github.com/o/r/pull/7" };
const det = { head: "feat", base: "main" };
const ci = ciPrompt(pr, det, [{ name: "test", url: "u1", workflow: "CI", log: "boom" }, { name: "lint", url: "u2", why: "not a GitHub Actions job" }], 3);
assert.ok(ci.includes("3 failing checks") && ci.includes("### 1. test (CI)") && ci.includes("```text\nboom\n```"));
assert.ok(ci.includes("No log fetched (not a GitHub Actions job)") && ci.includes("1 more failing"));
assert.ok(ci.includes("gh pr checkout 7 -R o/r") && ci.includes("Do not skip, disable or loosen tests"));
const huge = ciPrompt(pr, det, Array.from({ length: 6 }, (_v, i) => ({ name: `j${i}`, log: "x\n".repeat(20000) })));
assert.ok(huge.length <= PROMPT_MAX && huge.includes("Summarize what failed"));   // capped, and the steps survive the cut

// ── Address reviews: unresolved threads only, with replies; change requests.
const threads = parseThreads(JSON.stringify({ data: { repository: { pullRequest: {
  reviewThreads: { nodes: [
    { isResolved: true, path: "a.js", line: 1, comments: { nodes: [{ author: { login: "x" }, body: "done" }] } },
    { isResolved: false, isOutdated: true, path: "b.js", line: null, originalLine: 9, comments: { nodes: [
      { author: { login: "amy" }, body: "rename this", url: "c1" }, { author: { login: "me" }, body: "why?" }] } },
    { isResolved: false, path: "c.js", line: 3, comments: { nodes: [{ author: null, body: "  " }] } }] },
  reviews: { nodes: [{ author: { login: "bob" }, body: "tests please" }, { author: { login: "z" }, body: "" }] } } } } }));
assert.equal(threads.threads.length, 1);                            // resolved and empty threads dropped
assert.deepStrictEqual([threads.threads[0].path, threads.threads[0].line, threads.threads[0].outdated], ["b.js", 9, true]);
assert.deepStrictEqual(threads.asks.map((r) => r.who), ["bob"]);
const rv = reviewPrompt(pr, det, threads);
assert.ok(rv.includes("- [ ] 1. `b.js:9` (outdated) — @amy:") && rv.includes("> rename this") && rv.includes("↳ @me:"));
assert.ok(rv.includes("- @bob:") && rv.includes("Do not resolve threads"));

// ── Send diff, Ask agent.
const dp = diffPrompt(pr, "src/a.ts", parts[0].text);
assert.ok(dp.includes("the change to `src/a.ts`") && dp.includes("```diff\ndiff --git a/src/a.ts"));
assert.ok(diffPrompt(pr, null, "+x\n".repeat(20000)).length <= PROMPT_MAX);
assert.ok(askPrompt(pr).includes("gh pr diff 7 -R o/r"));

// ── PR worktrees: Herdr's worktrees.directory, the repo's folder name, pr-<n>.
assert.equal(worktreeRoot(null, "/Users/me"), "/Users/me/.herdr/worktrees");
assert.equal(worktreeRoot('{"worktrees":{"directory":"~/wt/"}}', "/Users/me/"), "/Users/me/wt");
assert.throws(() => worktreeRoot('{"worktrees":{"directory":"rel/path"}}', "/h"));
assert.equal(repoName("/x/Onyx-Git/.git"), "Onyx-Git");
assert.equal(repoName("/x/proj/.bare"), "proj");
assert.equal(repoName("/x/repo.git"), "repo");
assert.equal(prWorktreePath("/w", "Onyx-Git", 12), "/w/Onyx-Git/pr-12");
console.log("onyx-prs: all checks passed");
