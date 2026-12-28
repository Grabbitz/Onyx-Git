import { exec } from "herdr";
import { inside, place } from "./worktrees.js";

export const FILTERS = [["all", "All"], ["working", "Working"], ["attention", "Needs attention"], ["finished", "Finished"], ["overlap", "With overlaps"]];
const agentRank = { blocked: 0, working: 1, done: 2, idle: 3 };

export const compareRows = (a, b) => Number(b.attention) - Number(a.attention) || Number(b.working) - Number(a.working) ||
  Number(b.main) - Number(a.main) || Number(a.finished) - Number(b.finished);
export function dashboardRows(trees, spaces, panes, agents, on, prs, ownerPaths = null) {
  const local = spaces.filter((s) => (s.machine ?? undefined) === on);
  const bySpace = new Map(local.map((s) => [s.id, s]));
  const byTab = new Map(local.flatMap((s) => s.tabs.map((tab) => [tab.id, s])));
  const byPane = new Map(panes.map((p) => [p.pane, p]));
  const rows = trees.map((r) => ({ ...r, agents: [], overlap: [], pr: prs.get(r.path) ?? null }));
  // A nested worktree owns its paths, not the enclosing checkout.
  const byPath = new Map(rows.filter((r) => !r.prunable).map((r) => [r.path, r]));
  const deepest = [...(ownerPaths ?? byPath.keys())].sort((a, b) => b.length - a.length);
  const owner = (path) => byPath.get(deepest.find((dir) => inside(path, dir)));
  for (const s of local) {
    const r = owner(place(s, panes));
    if (r && (!r.space || s.active)) r.space = s;
  }
  for (const p of panes) {
    const s = byTab.get(p.tab), r = s && owner(p.cwd);
    if (r && (!r.pane || p.focused)) { r.pane = p; r.paneSpace = s; }
  }
  for (const a of agents) {
    const s = bySpace.get(a.space), p = byPane.get(a.pane);
    const r = s && owner(p?.cwd || place(s, panes));
    if (r) r.agents.push(a);
  }
  const files = new Map();
  for (const r of rows) for (const file of r.files ?? []) {
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(r);
  }
  for (const [file, owners] of files) if (owners.length > 1) for (const r of owners) {
    r.overlap.push({ file, others: owners.filter((w) => w !== r).map(({ branch, head }) => ({ branch, head })) });
  }
  for (const r of rows) {
    r.agents.sort((a, b) => (agentRank[a.status] ?? 4) - (agentRank[b.status] ?? 4));
    r.working = r.agents.some((a) => a.status === "working");
    r.attention = Boolean(r.error || r.prunable || r.overlap.length || r.pr?.checks === "fail" || r.agents.some((a) => a.status === "blocked"));
    r.finished = !r.main && Boolean(r.pr?.state === "MERGED" || r.finished);
  }
  return rows.sort(compareRows);
}

const read = (args, cwd, on) => exec("gh", args, { cwd, on, timeout: 8000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
const fields = `number title url state isDraft additions deletions changedFiles updatedAt headRefName headRefOid headRepository{nameWithOwner} author{login} commits(last:1){nodes{commit{statusCheckRollup{state}}}}`;
const quote = (value) => JSON.stringify(value);

export function matchWorktreePR(tree, candidates, repo) {
  // An equal branch name alone is not evidence for a PR from a fork.
  const exact = candidates.filter((p) => p.headRefOid === tree.head);
  if (tree.main && !tree.branch) return null;
  const own = tree.branch ? candidates.filter((p) => p.headRefName === tree.branch && p.headRepository?.nameWithOwner?.toLowerCase() === repo.toLowerCase()) : [];
  const pr = exact.find((p) => p.state === "OPEN") ?? own.find((p) => p.state === "OPEN") ?? exact[0] ?? own[0];
  if (!pr) return null;
  const state = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  return { key: `${repo}#${pr.number}`, repo, number: pr.number, title: pr.title, url: pr.url, state: pr.state,
    draft: pr.isDraft, author: pr.author?.login ?? "ghost", add: pr.additions, del: pr.deletions, files: pr.changedFiles,
    updated: Date.parse(pr.updatedAt), head: pr.headRefOid, labels: [],
    checks: ({ SUCCESS: "pass", ERROR: "fail", FAILURE: "fail", EXPECTED: "pending", PENDING: "pending" })[state] ?? null };
}

// One repository lookup and GraphQL batches, not a gh process per worktree. Use
// the source machine's authentication, and do not send local filenames to GitHub.
export async function worktreePRs(trees, cwd, on, current) {
  const out = new Map();
  const rows = trees.filter((r) => !r.prunable && (r.branch || (!r.main && /\/pr-[1-9]\d*$/.test(r.path))));
  if (!rows.length || !current()) return out;
  const remote = await read(["repo", "view", "--json", "nameWithOwner,url"], cwd, on);
  if (remote.code !== 0) {
    if (/no git remotes|none of the git remotes/i.test(remote.stderr)) return out;
    throw new Error(remote.stderr?.trim().split("\n").pop() || "Couldn’t read the GitHub repository.");
  }
  const { nameWithOwner: repo, url } = JSON.parse(remote.stdout);
  const [owner, name] = repo.split("/");
  const host = /^https?:\/\/([^/]+)\//.exec(url)?.[1];
  if (!host) throw new Error("GitHub didn’t return a repository host.");
  for (let i = 0; i < rows.length && current(); i += 12) {
    const batch = rows.slice(i, i + 12);
    const queries = batch.map((r, j) => r.branch
      ? `w${j}:pullRequests(headRefName:${quote(r.branch)},first:20,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${fields}}}`
      : `w${j}:pullRequest(number:${Number(r.path.match(/pr-(\d+)$/)[1])}){${fields}}`);
    const query = `query{repository(owner:${quote(owner)},name:${quote(name)}){${queries.join(" ")}}}`;
    const result = await read(["api", "graphql", "--hostname", host, "-f", `query=${query}`], cwd, on);
    if (result.code !== 0) throw new Error(result.stderr?.trim().split("\n").pop() || "Couldn’t read pull requests.");
    const repoData = JSON.parse(result.stdout).data?.repository;
    if (!repoData) throw new Error("GitHub didn’t return the repository.");
    for (const [j, r] of batch.entries()) {
      const node = repoData[`w${j}`];
      if (!node) continue;
      const pr = matchWorktreePR(r, node.nodes ?? [node], repo);
      if (pr) out.set(r.path, { ...pr, key: host === "github.com" ? pr.key : `${host}/${pr.key}`, host });
    }
  }
  return out;
}
