import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./load.mjs";

const own = { ...load("mods/onyx-prs/worktree.js", ["worktreeRoot", "repoName"]),
  ...load("mods/onyx-prs/agentic.js", ["PROMPT_MAX"]) };
const mod = name => fs.readFileSync(new URL(`../mods/onyx-prs/${name}.js`, import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replace(/^export /gm, "");
const inject = (file, names, env) => new Function(...Object.keys(env), `${mod(file)}\nreturn { ${names} };`)(...Object.values(env));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "onyx-issue-")));
const repo = path.join(tmp, "project"), origin = path.join(tmp, "origin.git"), root = path.join(tmp, "separate trees");
const remote = "git.example.test/acme/project", host = "remote-dev", on = [];
const alias = path.join(tmp, "alias");
fs.symlinkSync(tmp, alias, "dir");
const ok = stdout => ({ code: 0, stdout, stderr: "" });
const proc = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", env: {
  ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com",
} });
const git = (cwd, ...args) => {
  const r = proc(cwd, args);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const issue = { number: 42, state: "OPEN", title: "Bug: whitespace and cafés", updatedAt: "2026-06-01", body: "Expected result",
  url: `https://${remote}/issues/42`, labels: { nodes: [{ name: "bug" }] }, comments: { totalCount: 2,
    nodes: [{ author: null, body: "Try more cases" }, { author: { login: "dev" }, body: "A reproduction" }] } };
let tip, pushURL = `git@git.example.test:acme/project.git`, login = "dev", calls = [];
const exec = async (program, args, opts) => {
  on.push(opts.on); calls.push({ program, args, cwd: opts.cwd });
  if (program === "sh") return ok(tmp);
  if (program === "git") {
    if (args[0] === "remote" && args[1] === "get-url") return ok(args.includes("--push") ? pushURL : `ssh://git@${remote}.git`);
    const r = proc(opts.cwd, args);
    return { code: r.status, stderr: r.stderr, stdout: r.stdout };
  }
  assert.equal(program, "gh");
  if (args[0] === "repo") return ok(JSON.stringify({ nameWithOwner: "acme/project", url: `https://${remote}` }));
  if (args[0] === "issue") return ok(JSON.stringify([{ number: issue.number, title: issue.title }]));
  if (args[0] === "api") {
    assert.equal(args[args.indexOf("--hostname") + 1], "git.example.test");
    const picked = args.includes("number=42") ? issue : null;
    return ok(JSON.stringify({ data: { viewer: { login }, repository: { issue: picked, defaultBranchRef: { name: "main", target: { oid: tip } } } } }));
  }
  if (args[0] === "pr") return ok(`https://${remote}/pull/88\n`);
  assert.fail(args.join(" "));
};

try {
  git(tmp, "init", "--bare", origin);
  git(tmp, "init", "-b", "main", repo);
  fs.writeFileSync(path.join(repo, "example.txt"), "base\n");
  git(repo, "add", "."); git(repo, "commit", "-m", "base");
  git(repo, "remote", "add", "origin", origin); git(repo, "push", "origin", "main");
  tip = git(repo, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(repo, "example.txt"), "keep this local work\n");

  const ops = inject("issues", "issueSource, listIssues, planIssue, issueBranch, issuePrompt, quotaLeft, startIssue, verifyTree, reviewIssue, publishIssue",
    { ...own, exec, home: () => assert.fail("used local home for remote worktree"), appHome: () => tmp,
      readTextFile: async () => JSON.stringify({ worktrees: { directory: `${alias}/separate trees` } }) });
  const source = await ops.issueSource({ cwd: repo, on: host });
  assert.deepEqual((await ops.listIssues(source)).map(i => i.number), [42]);
  await assert.rejects(ops.planIssue(source, 99), /isn’t an open issue/);
  const job = await ops.planIssue(source, 42);
  assert.equal(job.path, path.join(alias, "separate trees", "project", "issue-42"));
  assert.equal(job.branch, "fix/42-bug-whitespace-and-caf-s");
  assert.equal(ops.issueBranch({ ...issue, title: "แก้หน้าต่าง", labels: { nodes: [] } }), "feat/42-issue");
  const result = await ops.startIssue(job);
  const { prompt } = result;
  assert.equal(result.path, path.join(root, "project", "issue-42"));
  assert.match(prompt, /Expected result[\s\S]*@ghost: Try more cases[\s\S]*@dev: A reproduction/);
  assert.match(prompt, /Do not push, create a PR/);
  assert.equal(git(job.path, "rev-parse", "HEAD"), tip);
  assert.equal(fs.readFileSync(path.join(repo, "example.txt"), "utf8"), "keep this local work\n");
  const long = ops.issuePrompt({ ...job, issue: { ...issue, body: "a".repeat(50000), comments: { ...issue.comments, nodes: [{ body: "b".repeat(50000) + "Latest detail" }] } } });
  assert.ok(long.length <= own.PROMPT_MAX);
  assert.match(long, /Latest detail[\s\S]*Context shortened[\s\S]*Stop for human review/);

  issue.title = "Retitled after starting";
  const resumed = await ops.planIssue(source, 42);
  assert.equal(resumed.branch, job.branch);
  assert.equal(resumed.path, result.path);
  assert.equal(resumed.existing, true);
  await assert.rejects(ops.startIssue(resumed), /existing worktree/);
  await assert.rejects(ops.reviewIssue(resumed), /No committed changes/);
  git(job.path, "switch", "-c", "different-branch");
  await assert.rejects(ops.verifyTree(resumed), /worktree changed/);
  await assert.rejects(ops.planIssue(source, 42), /use by another branch/);
  git(job.path, "switch", job.branch);
  fs.writeFileSync(path.join(job.path, "example.txt"), "committed fix\n");
  await assert.rejects(ops.reviewIssue(resumed), /Uncommitted changes/);
  git(job.path, "commit", "-am", "fix");
  const reviewed = await ops.reviewIssue(resumed);
  assert.match(reviewed.patch, /-base\n\+committed fix/);
  const expectNoWrite = async (promise, error) => {
    calls = [];
    await assert.rejects(promise, error);
    assert.equal(calls.some(c => ["push", "pr"].includes(c.args[0])), false);
  };
  await expectNoWrite(ops.publishIssue(resumed, reviewed, { login: "other", host: "git.example.test" }), /Expected other/);
  login = "different-user";
  await expectNoWrite(ops.publishIssue(resumed, reviewed), /Expected dev/);
  login = "dev";
  pushURL = "git@github.com:someone/fork.git";
  await expectNoWrite(ops.publishIssue(resumed, reviewed), /single origin push URL/);
  pushURL = `${remote}.git`; // A relative filesystem path, even though it looks like the repo.
  await expectNoWrite(ops.publishIssue(resumed, reviewed), /single origin push URL/);
  pushURL = `https://${remote}.git`;
  tip = git(job.path, "rev-parse", "HEAD");
  await expectNoWrite(ops.publishIssue(resumed, reviewed), /changed/);
  tip = git(repo, "rev-parse", "HEAD");
  git(job.path, "commit", "--allow-empty", "-m", "new HEAD");
  await expectNoWrite(ops.publishIssue(resumed, reviewed), /changed/);
  const fresh = await ops.reviewIssue(resumed);
  const ref = `refs/heads/${job.branch}`;
  git(origin, "update-ref", ref, tip);
  await expectNoWrite(ops.publishIssue(resumed, fresh), /already points at another commit/);
  git(origin, "update-ref", "-d", ref);
  git(job.path, "config", "push.followTags", "true");
  git(job.path, "tag", "-a", "local-release", "-m", "Not part of this PR", fresh.head);
  assert.equal(await ops.publishIssue(resumed, fresh), `https://${remote}/pull/88`);
  assert.equal(git(origin, "rev-parse", ref), fresh.head);
  assert.equal(git(origin, "tag", "--list"), "");
  assert.deepEqual(calls.at(-1), { program: "gh", cwd: result.path,
    args: ["pr", "create", "-R", remote, "--base", "main", "--head", job.branch, "--title", issue.title, "--body", "Closes #42"] });
  assert.ok(on.every(machine => machine === host));

  const ran = [], closings = [], agents = [{ key: "claude", installed: true, run: ["claude"] }, { key: "codex", installed: true, run: ["codex"] }];
  const queue = [], cx = { notify() {}, spawn: f => queue.push(f(cx)) };
  const flush = async () => { while (queue.length) await queue.shift(); };
  const { IssueFlow } = inject("issues-view", "IssueFlow", { ...ops, InputState: { new: () => ({ on() {} }) },
    planIssue: async () => job, startIssue: async () => result, run: (command, args) => ran.push([command, args]),
    knownAgents: async ({ on }) => { assert.equal(on, host); return agents; },
    closeOverlay: id => closings.push(id), spaces: () => [] });
  const flow = new IssueFlow(source, "dialog", cx);
  await flush(); flow.pick(42, cx); await flush();
  flow.agent = agents[1];
  flow.start(cx); flow.start(cx); await flush();
  assert.deepEqual(ran.filter(([command]) => command === "space.new"), [["space.new", { folder: result.path, machine: host,
    tab: "Issue #42", argv: ["codex"], task: prompt }]]);
  assert.deepEqual(closings, ["dialog"]);
  assert.equal(ops.quotaLeft({ providers: { codex: { agents: ["codex"], used: 96 } }, spare: [{ agents: ["claude"], left: 83 }] }, "codex"), 4);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("issue worktree, agent and PR review checks passed");
