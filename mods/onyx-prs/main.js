// Onyx PRs: a Pull requests page in the work area (the layout's "view" stack, child "prs"), in the
// manner of T3 Code's: your pull requests on the left (Review / Assigned / Authored, searchable,
// sortable, filterable), the one you pick on the right (Summary · Timeline · Code).
// Reads and acts on GitHub through `gh` only (`gh auth login` once). The header switches gh accounts
// and can bind one to a repo; Fix CI / Address reviews / Send diff hand an agent a ready prompt;
// Check out in worktree opens the PR as its own space.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, TextView, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, spaces, panes, focused, layout, theme, shared, setShared, run, agents, knownAgents, window, readTextFile, appHome, home, props } from "herdr";
import { parseDiff, splitDiff, visibleRows, diffOutdated, carryFiles, langOf, tokens } from "./diff.js";
import { THREADS_QUERY, actionsIds, tailLog, parseThreads, askPrompt, ciPrompt, reviewPrompt, diffPrompt } from "./agentic.js";
import { BINDINGS, parseAccounts, activeLogin, boundMismatch, bindRepo } from "./accounts.js";
import { worktreeRoot, repoName, prWorktreePath } from "./worktree.js";
import { IssueFlow, issueLauncher } from "./issues-view.js";

const FIELDS = "number title url state isDraft merged additions deletions changedFiles createdAt updatedAt author{login} " +
  "repository{nameWithOwner} labels(first:8){nodes{name color}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}";
const LIST_QUERY = `query($a:String!,$r:String!,$m:String!){a:search(query:$a,type:ISSUE,first:35){issueCount nodes{...on PullRequest{${FIELDS}}}}` +
  ` r:search(query:$r,type:ISSUE,first:35){issueCount nodes{...on PullRequest{${FIELDS}}}}` +
  ` m:search(query:$m,type:ISSUE,first:35){issueCount nodes{...on PullRequest{${FIELDS}}}}}`;
const VIEW_FIELDS = "number,title,body,state,isDraft,author,headRefName,baseRefName,additions,deletions,changedFiles,files," +
  "reviewRequests,latestReviews,labels,comments,reviews,commits,statusCheckRollup,updatedAt,mergedAt,url,headRefOid";
const STATES = { open: "is:open", merged: "is:merged", closed: "is:closed", any: "" };
const SORTS = [["updated", "Recently updated"], ["created", "Newest"], ["size", "Largest change"]];
const BADGE = "onyx-prs.badge"; // { review, login, at } — toolbar reads this
const WORKTREE_LINK = "onyx-prs.open-worktree";
const MAX_CI_LOGS = 6; // failing jobs whose logs Fix CI fetches
const LIST_CACHE = "onyx-prs.list"; // stale-while-revalidate: paint last list, refresh in background
const DETAIL_CACHE_MAX = 8;

// ── pure helpers (tests/onyx-prs.test.mjs runs these) ──────────────────────────────────────────

const ghRepo = (pr) => pr.host && pr.host !== "github.com" ? `${pr.host}/${pr.repo}` : pr.repo;

// statusCheckRollup.state -> "pass" | "fail" | "pending" | null
export function rollup(state) {
  if (state === "SUCCESS") return "pass";
  if (state === "FAILURE" || state === "ERROR") return "fail";
  if (state === "PENDING" || state === "EXPECTED") return "pending";
  return null;
}

// The GraphQL search answer -> { authored, review, assigned }, each { count, prs: [PR] }.
export function parseList(json) {
  const data = JSON.parse(json).data;
  const one = (s) => ({
    count: s?.issueCount ?? 0,
    prs: (s?.nodes ?? []).filter((n) => n && n.number).map((n) => ({
      key: `${n.repository.nameWithOwner}#${n.number}`, number: n.number, title: n.title, url: n.url,
      repo: n.repository.nameWithOwner, author: n.author?.login ?? "ghost",
      state: n.merged ? "MERGED" : n.state, draft: n.isDraft, add: n.additions, del: n.deletions, files: n.changedFiles,
      created: Date.parse(n.createdAt), updated: Date.parse(n.updatedAt),
      checks: rollup(n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state),
      labels: (n.labels?.nodes ?? []).map((l) => l.name),
    })),
  });
  return { authored: one(data.a), review: one(data.r), assigned: one(data.m) };
}

// Search text: words must all appear in "#n title author repo"; `label:x` needs that label.
export function matches(pr, text) {
  const hay = `#${pr.number} ${pr.title} ${pr.author} ${pr.repo}`.toLowerCase();
  return text.toLowerCase().split(/\s+/).filter(Boolean).every((w) =>
    w.startsWith("label:") ? pr.labels.some((l) => l.toLowerCase() === w.slice(6)) : hay.includes(w));
}

// Failing checks float to the top, then the chosen sort.
export function sortPRs(prs, how) {
  const key = how === "size" ? (p) => p.add + p.del : how === "created" ? (p) => p.created : (p) => p.updated;
  const fail = (p) => (p.checks === "fail" ? 1 : 0);
  return [...prs].sort((a, b) => fail(b) - fail(a) || key(b) - key(a));
}

// gh pr view --json -> what the right side shows.
export function parseDetail(json) {
  const d = JSON.parse(json);
  const outcome = (c) => c.__typename === "StatusContext"
    ? ({ SUCCESS: "pass", PENDING: "pending", EXPECTED: "pending" }[c.state] ?? "fail")
    : c.status !== "COMPLETED" ? "pending" : c.conclusion === "SUCCESS" ? "pass" : ["NEUTRAL", "SKIPPED"].includes(c.conclusion) ? "skip" : "fail";
  const reviewers = new Map();
  for (const r of d.reviewRequests ?? []) reviewers.set(r.login ?? r.name ?? r.slug, "PENDING");
  for (const r of d.latestReviews ?? []) reviewers.set(r.author?.login, r.state);
  const timeline = [
    ...(d.comments ?? []).map((c) => ({ kind: "comment", who: c.author?.login, text: c.body, at: Date.parse(c.createdAt) })),
    ...(d.reviews ?? []).map((r) => ({ kind: "review", state: r.state, who: r.author?.login, text: r.body, at: Date.parse(r.submittedAt) })),
    ...(d.commits ?? []).map((c) => ({ kind: "commit", who: c.authors?.[0]?.login ?? c.authors?.[0]?.name, text: c.messageHeadline, at: Date.parse(c.committedDate) })),
    ...(d.mergedAt ? [{ kind: "merged", at: Date.parse(d.mergedAt) }] : []),
  ].filter((i) => !Number.isNaN(i.at)).sort((a, b) => a.at - b.at);
  const paths = (d.files ?? []).map((f) => f.path).filter(Boolean);
  return {
    body: d.body ?? "", head: d.headRefName, base: d.baseRefName, author: d.author?.login ?? "ghost",
    add: d.additions, del: d.deletions, files: d.changedFiles, comments: (d.comments ?? []).length,
    reviewers: [...reviewers].map(([name, state]) => ({ name, state })),
    labels: (d.labels ?? []).map((l) => ({ name: l.name, color: l.color })),
    checks: (d.statusCheckRollup ?? []).map((c) => ({ name: c.name ?? c.context, url: c.detailsUrl ?? c.targetUrl, workflow: c.workflowName || null, outcome: outcome(c) })),
    timeline, paths,
    rev: d.headRefOid ? `${d.headRefOid}:${d.baseRefName}` : null, // what the diff is of: a push or a new base changes it
  };
}

// `gh` arguments for a review, or null when a comment / change request has no text: nothing is ever
// posted in your name that you didn't type.
export function reviewArgs(pr, kind, body) {
  const args = ["pr", "review", String(pr.number), "-R", ghRepo(pr)];
  if (kind === "approve") return [...args, "--approve"];
  const text = String(body ?? "").trim();
  return text ? [...args, kind === "changes" ? "--request-changes" : "--comment", "-b", text] : null;
}

// A failed exec -> the line worth showing.
export function why(r) {
  return String(r?.stderr ?? "").trim().split("\n").pop() || `exit ${r?.code}`;
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const m = Math.floor((now - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : new Date(ms).toLocaleDateString();
}

// Fetched buckets. Search text and hidden drafts filter the list only.
export function findListed(data, key) {
  if (!data || key == null || key === "") return null;
  for (const bucket of [data.review, data.assigned, data.authored]) {
    const pr = bucket?.prs?.find((p) => p.key === key);
    if (pr) return pr;
  }
  return null;
}

// keep refreshes the open row. leave is a quiet reload that must not swap or close the open PR.
// pick and clear run only when an explicit reload's open PR is gone from the buckets.
export function openAfterLoad(quiet, selectedKey, data, firstKey) {
  if (findListed(data, selectedKey)) return { op: "keep", key: selectedKey };
  if (quiet) return { op: "leave" };
  if (firstKey) return { op: "pick", key: firstKey };
  return { op: "clear" };
}

// ── the view ───────────────────────────────────────────────────────────────────────────────────

const ICONS = "mods/gh-prs/icons"; // herdr-github's, installed as gh-prs by install.sh
const CHROME = "mods/workspace-chrome"; // Herdr's shipped icons
const ico = (name, color, size = 14) => svg(`${ICONS}/${name}.svg`).flex_none().size(size).text_color(color);
const chev = (open, color, size = 12) => svg(`${CHROME}/chevron-${open ? "down" : "right"}.svg`).flex_none().size(size).text_color(color);
const MONO = "JetBrains Mono";
const HUES = ["#b8893a", "#5a7fb0", "#4a9a78", "#a66b8a", "#7a6aa8", "#a86b78", "#4a9a9a"];
// GPUI takes hex colours, not rgba(): a theme colour with an alpha byte (theme colours are #rrggbb).
const wash = (c, alpha) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c + alpha : c);
const HEAD_H = 30, ROW_H = 54, DIFF_H = 20, FILE_H = 32, GUTTER = 44;

// Never rejects: a gh/git that can't start reads as a failed run.
const gh = (args, opts) => exec("gh", args, opts).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
const git = (args, opts) => exec("git", args, opts).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

const avatar = (t, name, size = 16) => div().size(size).flex_none().rounded_full().flex().items_center().justify_center()
  .text_size(Math.round(size * 0.6)).font_bold().text_color(t.background)
  .bg(HUES[[...(name ?? "?")].reduce((h, c) => h + c.charCodeAt(0), 0) % HUES.length]).child((name ?? "?")[0].toUpperCase());

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) { const f = findNode(c, id); if (f) return f; }
  return null;
}

const skeleton = (t, w) => div().h(10).w(w).rounded(4).bg(t.hover ?? t.border);

export default class Prs extends View {
  init(_props, cx) {
    const options = props();
    if (options?.issueLauncher) { this.issueLauncher = true; return; }
    if (options?.issueFlow) { this.issueFlow = new IssueFlow(options.issueFlow, options.overlay, cx); return; }
    this.data = null; this.loading = false; this.err = ""; this.note = ""; this.noteErr = false;
    this.sort = localStorage.getItem("onyx-prs.sort") ?? "updated";
    this.state = localStorage.getItem("onyx-prs.state") ?? "open";
    this.scope = localStorage.getItem("onyx-prs.scope") ?? "all";
    this.hideDrafts = localStorage.getItem("onyx-prs.hideDrafts") === "1";
    this.query = ""; this.menu = null; this.login = shared(BADGE)?.login ?? "";
    this.sel = null; this.tab = "summary"; this.detail = null; this.diff = null;
    this.compose = null; // null | "comment" | "changes"
    this.codeFile = null; // Code tab: index of the picked file (the one "Send file" sends)
    this.collapsed = new Set(); // Code tab: indexes of folded files
    this.accounts = []; // gh auth status: [{ host, login, active, ok }]
    this.bindings = this.readBindings(); // repo -> the gh account its reviews must use
    this.menuRepos = []; // repos the accounts menu offers to bind (focused folder's, picked PR's)
    this.busy = {}; // action -> true while it runs (ci, reviews, worktree, switch); review: the kind being sent
    this.composeEmpty = true; // Send waits for text
    this.detailReq = 0; this.diffReq = 0; // the newest read wins
    this.detailStale = false; // the list reloaded while the page was hidden; the open PR didn't
    this.repoCache = {}; // cwd -> nameWithOwner
    this.detailCache = {}; // pr.key -> detail (session only; avoids re-waiting on re-pick)
    this.queuedLoad = null; // coalesce refreshes while a fetch is in flight
    this.scroll = VirtualListScrollHandle.new(); this.dscroll = VirtualListScrollHandle.new();
    this.loadedAt = 0; this.wasShown = false; this.wasActive = false;
    this.pendingLoad = null; // set during render; flushed on a timer (notify is illegal in render)
    this.input = InputState.new({ placeholder: "Search pull requests, or label:bug" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); cx.notify(); });
    this.composeInput = InputState.new({ placeholder: "Write a short review note…" });
    this.composeInput.on("change", (_e, cx) => { this.composeEmpty = !this.composeInput.value().trim(); cx.notify(); });
    const cached = this.readListCache();
    if (cached) {
      this.data = cached.data;
      this.loadedAt = cached.at;
      this.publishBadge();
      const pr = cached.sel ? this.findPr(cached.sel) : null;
      this.load(cx, { quiet: true }); // paint cache now; refresh behind the spinner
      if (pr) this.pick(pr, cx); // detail in parallel with list refresh
    } else {
      this.load(cx);
    }
    this.refreshAccounts(cx);
    // Faster while the page is open; always refresh the toolbar badge. True push needs gh event listen (preview).
    cx.timer.every(45000, (cx) => { if (this.shown()) this.load(cx, { quiet: true }); });
    cx.timer.every(180000, (cx) => { if (!this.shown()) this.load(cx, { quiet: true }); });
    cx.timer.every(250, (cx) => {
      if (this.shown()) this.openWorktreeLink(cx);
      if (!this.pendingLoad) return;
      const opts = this.pendingLoad;
      this.pendingLoad = null;
      this.load(cx, opts);
    });
  }

  findPr(key) {
    return findListed(this.data, key);
  }

  readListCache() {
    try {
      const c = JSON.parse(localStorage.getItem(LIST_CACHE) || "null");
      if (!c?.data || !c?.at) return null;
      if (c.state !== this.state || c.scope !== this.scope || Boolean(c.hideDrafts) !== this.hideDrafts) return null;
      if (c.login && this.login && c.login !== this.login) return null;
      if (Date.now() - c.at > 6 * 3600e3) return null; // older than 6h: treat as cold
      return c;
    } catch {
      return null;
    }
  }

  writeListCache() {
    try {
      localStorage.setItem(LIST_CACHE, JSON.stringify({
        at: this.loadedAt || Date.now(),
        state: this.state,
        scope: this.scope,
        hideDrafts: this.hideDrafts,
        login: this.login || "",
        sel: this.sel?.key ?? null,
        data: this.data,
      }));
    } catch { /* quota / private mode */ }
  }

  rememberDetail(key, detail) {
    if (!key || !detail || detail.error) return;
    this.detailCache[key] = detail;
    const keys = Object.keys(this.detailCache);
    if (keys.length <= DETAIL_CACHE_MAX) return;
    for (const k of keys.slice(0, keys.length - DETAIL_CACHE_MAX)) delete this.detailCache[k];
  }

  shown() { return findNode(layout(), "view")?.active === "prs"; }

  openWorktreeLink(cx) {
    const link = shared(WORKTREE_LINK);
    if (!link) return;
    setShared(WORKTREE_LINK, null);
    if (!link.pr || Date.now() - link.at > 10000) return;
    this.pick(link.pr, cx, link);
  }

  say(text, cx, isErr = false) {
    this.note = text; this.noteErr = isErr; cx.notify();
    cx.timer.after(6000, (cx) => { if (this.note === text) { this.note = ""; cx.notify(); } });
  }

  publishBadge() {
    const review = this.data?.review?.count ?? shared(BADGE)?.review ?? 0;
    setShared(BADGE, { review, login: this.login || shared(BADGE)?.login || "", at: Date.now() });
  }

  // Every signed-in gh account; the active one is the page's login. Older gh has no --json: read its text.
  refreshAccounts(cx) {
    cx.spawn(async (cx) => {
      const r = await gh(["auth", "status", "--json", "hosts"]);
      let list = r.code === 0 ? parseAccounts(r.stdout) : [];
      if (!list.length) {
        const plain = await gh(["auth", "status"]);
        list = parseAccounts(`${plain.stdout}\n${plain.stderr}`);
      }
      this.accounts = list;
      const login = activeLogin(list);
      if (login && login !== this.login) { this.login = login; this.publishBadge(); }
      cx.notify();
    });
  }

  switchAccount(a, cx) {
    this.menu = null;
    if (this.busy.switch || a.active) return cx.notify();
    this.busy.switch = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await gh(["auth", "switch", "-h", a.host, "-u", a.login]);
      this.busy.switch = false;
      if (r.code !== 0) return this.say(why(r), cx, true);
      this.login = a.login;
      this.accounts = this.accounts.map((x) => (x.host === a.host ? { ...x, active: x.login === a.login } : x));
      this.detailCache = {};
      this.publishBadge();
      this.say(`gh now uses ${a.login}`, cx);
      this.load(cx); // @me is someone else now
      this.refreshAccounts(cx);
    });
  }

  readBindings() {
    try { return JSON.parse(localStorage.getItem(BINDINGS) || "{}") ?? {}; } catch { return {}; }
  }

  bind(repo, login, cx) {
    this.bindings = bindRepo(this.bindings, repo, login);
    localStorage.setItem(BINDINGS, JSON.stringify(this.bindings));
    this.menu = null;
    this.say(login ? `${repo} reviews use ${login}` : `${repo} is no longer bound`, cx);
  }

  // The gh login a review of `pr` must use when the active one differs, else null.
  mismatch(pr) {
    return pr ? boundMismatch(this.bindings, pr.repo, this.login || shared(BADGE)?.login || "") : null;
  }

  openAccounts(cx) {
    if (this.menu === "accounts") { this.menu = null; return cx.notify(); }
    this.menu = "accounts";
    this.menuRepos = this.sel ? [this.sel.repo] : [];
    cx.notify();
    this.refreshAccounts(cx);
    cx.spawn(async (cx) => {
      const repo = await this.focusedRepo();
      if (repo && !this.menuRepos.some((r) => r.toLowerCase() === repo.toLowerCase())) this.menuRepos = [repo, ...this.menuRepos];
      cx.notify();
    });
  }

  // "owner/name" of the focused folder's repo, or "".
  async focusedRepo() {
    const f = focused();
    if (!f?.cwd) return "";
    const on = spaces().find((s) => s.id === f.space)?.machine ?? undefined;
    return this.repoAt(f.cwd, on);
  }

  async repoAt(cwd, on) {
    const key = `${on ?? ""}:${cwd}`;
    if (this.repoCache[key]) return this.repoCache[key];
    const r = await exec("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd, on }).catch(() => null);
    const name = r && r.code === 0 ? r.stdout.trim() : "";
    if (name) this.repoCache[key] = name;
    return name;
  }

  // The space working on `repo`: one on `branch` (a PR's worktree) first, else the first.
  async findSpaceForRepo(repo, branch) {
    const want = repo.toLowerCase();
    const ps = panes();
    let first = null;
    for (const s of spaces()) {
      const cwd = place(s, ps);
      if (!cwd) continue;
      const on = s.machine ?? undefined;
      const name = await this.repoAt(cwd, on);
      if (name.toLowerCase() !== want) continue;
      const hit = { id: s.id, cwd, on };
      if (!branch || s.branch === branch) return hit;
      first ??= hit;
    }
    return first;
  }

  load(cx, opts = {}) {
    if (this.loading) { this.queuedLoad = opts; return; }
    this.loading = true;
    // Keep the last list on screen while refreshing; only a cold start shows skeletons.
    if (!opts.quiet && !this.data) this.err = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const repo = this.scope === "repo" ? await this.focusedRepo() : "";
        if (this.scope === "repo" && !repo && !opts.quiet) this.say("The focused folder isn't a GitHub repo: showing all.", cx, true);
        const q = (who) => `is:pr ${who} ${STATES[this.state] ?? ""} ${repo ? `repo:${repo}` : ""} sort:updated-desc`;
        const r = await exec("gh", ["api", "graphql", "-f", `query=${LIST_QUERY}`,
          "-f", `a=${q("author:@me")}`, "-f", `r=${q("review-requested:@me")}`,
          "-f", `m=${q("assignee:@me")}`]);
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `gh exit ${r.code}`);
        this.data = parseList(r.stdout);
        this.loadedAt = Date.now();
        this.publishBadge();
        const first = this.groups()[0]?.prs[0] ?? null;
        const choice = this.worktreeLink ? { op: "leave" }
          : openAfterLoad(Boolean(opts.quiet), this.sel?.key ?? null, this.data, first?.key ?? null);
        if (choice.op === "keep") this.sel = this.findPr(choice.key);
        else if (choice.op === "pick" && first) this.pick(first, cx);
        else if (choice.op === "clear") { this.sel = null; this.detail = null; }
        // The open PR's checks, reviews and diff follow the list (also once it left the list, e.g. after you approved it).
        if (this.sel && (choice.op === "keep" || choice.op === "leave")) {
          const open = this.sel;
          if (!opts.quiet || this.shown()) cx.spawn((cx) => this.readDetail(open, cx, !opts.quiet));
          else this.detailStale = true;
        }
        this.writeListCache();
      } catch (e) {
        if (!opts.quiet || !this.data) this.err = `${e?.message ?? e}${/auth|login|token/i.test(String(e?.message)) ? " — run `gh auth login`" : ""}`;
      }
      this.loading = false;
      const next = this.queuedLoad;
      this.queuedLoad = null;
      cx.notify();
      if (next) this.load(cx, next);
    });
  }

  groups() {
    if (!this.data) return [];
    const filtered = Boolean(this.query.trim()) || this.hideDrafts;
    const make = (id, label, g, seen) => {
      let prs = g.prs.filter((p) => !(this.hideDrafts && p.draft) && matches(p, this.query) && !seen.has(p.key));
      prs = sortPRs(prs, this.sort);
      for (const p of prs) seen.add(p.key);
      return { id, label, prs, count: filtered ? prs.length : Math.max(g.count, prs.length) };
    };
    const seen = new Set();
    // Review → Assigned → Authored; dedupe so a PR appears once, in the most urgent bucket.
    return [
      make("review", "Review requested", this.data.review, seen),
      make("assigned", "Assigned", this.data.assigned ?? { count: 0, prs: [] }, seen),
      make("authored", "Authored", this.data.authored, seen),
    ].filter((g) => g.prs.length);
  }

  pick(pr, cx, link = null) {
    this.worktreeLink = link;
    this.sel = pr; this.tab = "summary"; this.diff = null; this.diffReq++; this.compose = null;
    this.codeFile = null; this.collapsed = new Set(); this.dscroll = VirtualListScrollHandle.new();
    const cached = this.detailCache[pr.key];
    this.detail = cached || null; // show last detail instantly when re-opening the same PR
    this.writeListCache();
    cx.notify();
    if (link?.fix && !this.busy.ci) this.fixCI(cx, true);
    else cx.spawn((cx) => this.readDetail(pr, cx, true));
  }

  // Reads a PR's detail and, while it is the open one, shows it: tab, folds and a half-written note stay.
  // A failed read keeps the last good detail (`loud`: and says so). Returns the detail, or { error }.
  async readDetail(pr, cx, loud = false) {
    const req = ++this.detailReq;
    this.detailStale = false;
    const r = await gh(["pr", "view", String(pr.number), "-R", ghRepo(pr), "--json", VIEW_FIELDS]);
    const got = r.code === 0 ? parseDetail(r.stdout) : { error: why(r) };
    if (this.sel?.key !== pr.key || req !== this.detailReq) return got;
    if (!got.error) {
      this.detail = got;
      this.rememberDetail(pr.key, got);
      if (diffOutdated(this.diff, got.rev)) {
        if (this.tab === "code") this.loadDiff(cx);
        else this.diff.stale = true; // read again when the Code tab opens
      }
    } else if (!this.detail || this.detail.error) this.detail = got;
    else if (loud) this.say(`Couldn't refresh #${pr.number}: ${got.error}`, cx, true);
    cx.notify();
    return got;
  }

  setTab(tab, cx) {
    this.tab = tab; cx.notify();
    if (tab !== "code" || !this.sel || (this.diff && !this.diff.stale && !this.diff.error)) return;
    this.loadDiff(cx);
  }

  // Reads the open PR's diff. After a push the old one stays on screen until the new one is in.
  loadDiff(cx) {
    const pr = this.sel, req = ++this.diffReq, rev = this.detail?.rev ?? null;
    this.diff = this.diff?.files ? { ...this.diff, stale: true, rev } : { loading: true, rev };
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await gh(["pr", "diff", String(pr.number), "-R", ghRepo(pr), "--color", "never"]);
      if (this.sel?.key !== pr.key || req !== this.diffReq) return;
      const at = rev ?? this.detail?.rev ?? null; // opened before the detail came in
      if (r.code !== 0) this.diff = { error: why(r), rev: at };
      else {
        const files = splitDiff(r.stdout);
        const kept = carryFiles(this.diff?.files, files, this.codeFile, this.collapsed);
        this.codeFile = kept.picked; this.collapsed = kept.collapsed;
        // Pushed to while this was loading behind another tab: read again when the Code tab opens.
        this.diff = { rows: parseDiff(r.stdout), files, raw: r.stdout, rev: at, stale: diffOutdated({ rev: at }, this.detail?.rev),
          viewed: this.readViewed(files) };
      }
      cx.notify();
    });
  }

  checkout(cx) {
    cx.spawn((cx) => this.doCheckout(cx));
  }

  async doCheckout(cx) {
    const pr = this.sel;
    if (!pr) return;
    let f = focused();
    let cwd = f?.cwd, on = spaces().find((s) => s.id === f?.space)?.machine ?? undefined;
    let here = cwd ? await this.repoAt(cwd, on) : "";
    if (!here || here.toLowerCase() !== pr.repo.toLowerCase()) {
      const hit = await this.findSpaceForRepo(pr.repo);
      if (hit) {
        run("space.select", { id: hit.id });
        cwd = hit.cwd; on = hit.on; here = pr.repo;
        this.say(`Switched to space for ${pr.repo}`, cx);
      }
    }
    if (!cwd) return this.say("Focus a terminal in the repo first.", cx, true);
    if (!here || here.toLowerCase() !== pr.repo.toLowerCase()) {
      return this.say(`No space is ${pr.repo}. Copy the command and run it there.`, cx, true);
    }
    const r = await gh(["pr", "checkout", String(pr.number), "-R", ghRepo(pr)], { cwd, on });
    if (r.code === 0) this.say(`Checked out #${pr.number} in ${cwd}`, cx);
    else this.say(why(r), cx, true);
  }

  // A new git worktree on the PR, opened as its own space: the main checkout keeps its uncommitted work.
  // <worktrees.directory>/<repo>/pr-<n>; one already there is opened again.
  checkoutWorktree(cx) {
    const pr = this.sel;
    if (!pr || this.busy.worktree) return;
    this.busy.worktree = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await this.doWorktree(pr, cx); } finally { this.busy.worktree = false; cx.notify(); }
    });
  }

  async doWorktree(pr, cx) {
    const hit = await this.findSpaceForRepo(pr.repo);
    if (!hit) return this.say(`No space is ${pr.repo}: open the repo as a space first.`, cx, true);
    const on = hit.on;
    const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: hit.cwd, on });
    if (common.code !== 0) return this.say(why(common), cx, true);
    const repoDir = common.stdout.trim().replace(/\/\.git$/, "");
    const userHome = on ? (await exec("sh", ["-c", 'printf %s "$HOME"'], { on }).catch(() => null))?.stdout?.trim() : home();
    if (!userHome) return this.say("Couldn't find that machine's home folder.", cx, true);
    let path;
    try { path = prWorktreePath(worktreeRoot(await readTextFile(`${appHome()}/settings.json`), userHome), repoName(common.stdout.trim()), pr.number); }
    catch (e) { return this.say(String(e?.message ?? e), cx, true); }
    const list = await git(["worktree", "list", "--porcelain"], { cwd: repoDir, on });
    if (list.code === 0 && list.stdout.split("\n").includes(`worktree ${path}`)) {
      this.openSpaceAt(path, on);
      return this.say(`Opened the worktree for #${pr.number}`, cx);
    }
    this.say(`Making a worktree for #${pr.number}…`, cx);
    const add = await git(["worktree", "add", "--detach", path], { cwd: repoDir, on, timeout: 600000 });
    if (add.code !== 0) return this.say(why(add), cx, true);
    // gh fetches the PR (forks too) and makes its branch; a branch already checked out elsewhere stays detached.
    const checkout = ["pr", "checkout", String(pr.number), "-R", ghRepo(pr)];
    let r = await gh(checkout, { cwd: path, on, timeout: 600000 });
    if (r.code !== 0 && /already (checked out|used by worktree)/i.test(r.stderr)) r = await gh([...checkout, "--detach"], { cwd: path, on, timeout: 600000 });
    if (r.code !== 0) {
      await git(["worktree", "remove", "--force", path], { cwd: repoDir, on });
      return this.say(why(r), cx, true);
    }
    this.openSpaceAt(path, on);
    this.say(`Checked out #${pr.number} in its own worktree`, cx);
  }

  // Show the space whose terminal is in `path`, or start one there (unnamed: it follows the folder and
  // nests under its repo in Spaces).
  openSpaceAt(path, on) {
    run("layout.select", { stack: "view", child: "main" });
    const ps = panes();
    const inside = (p) => p === path || Boolean(p?.startsWith(`${path}/`));
    const s = spaces().find((s) => (s.machine ?? null) === (on ?? null) && inside(place(s, ps)));
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: path, machine: on ?? "" });
  }

  reviewAction(kind, cx) {
    // kind: "approve" | "comment" | "changes"
    const want = this.mismatch(this.sel);
    if (want) return this.say(`${this.sel.repo} is bound to ${want}: switch accounts first.`, cx, true);
    if (this.busy.review) return this.say("Still sending the last review…", cx);
    if (kind === "approve") return cx.spawn((cx) => this.doReview("approve", "", cx));
    this.compose = kind; this.composeInput.set_value(""); this.composeEmpty = true; cx.notify();
  }

  async doReview(kind, body, cx) {
    const pr = this.sel;
    if (!pr || this.busy.review) return; // one at a time: a second click would post it twice
    const want = this.mismatch(pr);
    if (want) return this.say(`${pr.repo} is bound to ${want}: switch accounts first.`, cx, true);
    const args = reviewArgs(pr, kind, body);
    if (!args) return this.say("Write a note first.", cx, true);
    this.busy.review = kind;
    cx.notify();
    const r = await gh(args);
    this.busy.review = null;
    if (r.code === 0) {
      this.say(kind === "approve" ? `Approved #${pr.number}` : kind === "changes" ? `Requested changes on #${pr.number}` : `Commented on #${pr.number}`, cx);
      if (this.sel?.key === pr.key) this.pick(this.sel, cx, this.worktreeLink && { ...this.worktreeLink, fix: false });
      else delete this.detailCache[pr.key]; // you moved on: leave that PR open
    } else this.say(why(r), cx, true);
  }

  // Starts `prompt` as a new agent tab in the PR's space (its worktree first): the agent working there,
  // else the first installed one. No agent to start: the prompt goes to the clipboard.
  // inRepo: the prompt commits and pushes, so it only ever starts in a space of the PR's repo. Read-only
  // reviews work through `gh` and may start in the focused space instead.
  async launchAgent(pr, prompt, name, cx, inRepo = false) {
    const link = inRepo && this.worktreeLink;
    const detail = this.detail;
    let hit;
    if (link) {
      const target = link.target;
      const matches = async () => {
        const s = target && spaces().find((s) => s.id === target.id && (s.machine ?? null) === target.on);
        if (!s || !detail?.rev || detail.head !== target.branch) return false;
        const cwd = target.cwd, on = target.on;
        const [head, ref, top] = await Promise.all([
          git(["rev-parse", "HEAD"], { cwd, on }), git(["symbolic-ref", "--short", "HEAD"], { cwd, on }),
          git(["rev-parse", "--show-toplevel"], { cwd, on }),
        ]);
        return [head, ref, top].every((r) => r.code === 0) &&
          detail.rev.startsWith(`${head.stdout.trim()}:`) && ref.stdout.trim() === target.branch && top.stdout.replace(/\n$/, "") === cwd;
      };
      if (!(await matches())) {
        return this.say("The linked worktree isn’t on this PR’s current head. Open it and update the branch before starting an agent.", cx, true);
      }
      if (this.worktreeLink !== link || !this.shown()) return;
      hit = target;
    } else hit = await this.findSpaceForRepo(pr.repo, detail?.head);
    if (inRepo && !hit) {
      cx.write_to_clipboard(prompt);
      return this.say(`No space is ${pr.repo}: prompt copied. Open the repo as a space, then paste it into an agent there.`, cx, true);
    }
    const spaceId = hit?.id ?? focused()?.space ?? spaces().find((s) => s.active)?.id;
    const space = spaces().find((s) => s.id === spaceId);
    const cwd = hit?.cwd ?? (focused()?.space === spaceId ? focused()?.cwd : null) ?? space?.folder;
    let argv = null;
    try {
      const list = (await knownAgents({ on: space?.machine })).filter((a) => a.installed);
      const mine = agents().filter((a) => a.space === spaceId);
      const live = mine.find((a) => a.focused) ?? mine[0];
      argv = (live && list.find((k) => k.key === live.program?.key)?.run) ?? list[0]?.run ?? null;
    } catch { /* no agent list: copy instead */ }
    if (link && (this.worktreeLink !== link || !this.shown())) return;
    if (!argv || !spaceId) {
      cx.write_to_clipboard(prompt);
      const a = agents().find((x) => x.space === spaceId) ?? (inRepo ? null : agents()[0]);
      if (a) run("agent.focus", { terminal: a.address });
      return this.say(`${name}: prompt copied — paste it into an agent.`, cx);
    }
    run("layout.select", { stack: "view", child: "main" });
    run("tab.new", { space: spaceId, folder: cwd, argv, name, task: prompt });
    this.say(`Started ${name}`, cx);
  }

  askAgent(cx) {
    const pr = this.sel;
    if (pr) cx.spawn((cx) => this.launchAgent(pr, askPrompt({ ...pr, repo: ghRepo(pr) }), `Review #${pr.number}`, cx));
  }

  // Runs one agent action at a time per kind; `work` returns the prompt, or null when it said why not.
  agentAction(kind, cx, work, fresh = false) {
    const pr = this.sel, d = this.detail, link = this.worktreeLink;
    if (!pr || (!fresh && (!d || d.error)) || this.busy[kind]) return;
    this.busy[kind] = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await work(pr, d, cx);
        if (out && this.sel?.key === pr.key && this.worktreeLink === link) await this.launchAgent(pr, out.prompt, out.name, cx, true);
      } finally { this.busy[kind] = false; cx.notify(); }
    });
  }

  // Fix CI: the failing jobs' failed-step logs (GitHub Actions; other CI by link) in one prompt.
  fixCI(cx, linked = false) {
    this.agentAction("ci", cx, async (pr, _shown, cx) => {
      const d = await this.readDetail(pr, cx); // the checks as they are now, not as last drawn
      if (d.error) { this.say(d.error, cx, true); return null; }
      const failing = d.checks.filter((c) => c.outcome === "fail");
      if (!failing.length) { this.say("No failing checks.", cx); return null; }
      this.say(`Reading the logs of ${failing.length} failing check${failing.length === 1 ? "" : "s"}…`, cx);
      const failures = await Promise.all(failing.slice(0, MAX_CI_LOGS).map(async (c) => {
        const ids = actionsIds(c.url);
        if (!ids) return { ...c, why: "not a GitHub Actions job" };
        const r = await gh(["run", "view", ...(ids.job ? ["--job", ids.job] : [ids.run]), "-R", ghRepo(pr), "--log-failed"], { timeout: 90000 });
        return r.code === 0 && r.stdout.trim() ? { ...c, log: tailLog(r.stdout) } : { ...c, why: r.code === 0 ? "no failed step logged" : why(r) };
      }));
      return { prompt: ciPrompt({ ...pr, repo: ghRepo(pr) }, d, failures, failing.length), name: `Fix CI #${pr.number}` };
    }, linked);
  }

  // Address reviews: every unresolved review thread (and reviews asking for changes) as a checklist.
  addressReviews(cx) {
    this.agentAction("reviews", cx, async (pr, d, cx) => {
      const [owner, name] = pr.repo.split("/");
      const r = await gh(["api", "graphql", ...(pr.host ? ["--hostname", pr.host] : []), "-f", `query=${THREADS_QUERY}`, "-f", `o=${owner}`, "-f", `n=${name}`, "-F", `p=${pr.number}`]);
      if (r.code !== 0) { this.say(why(r), cx, true); return null; }
      const found = parseThreads(r.stdout);
      if (!found.threads.length && !found.asks.length) { this.say(`No unresolved review comments on #${pr.number}.`, cx); return null; }
      return { prompt: reviewPrompt({ ...pr, repo: ghRepo(pr) }, d, found), name: `Reviews #${pr.number}` };
    });
  }

  // Send diff / Send file: the PR's diff (or one file's piece) for the agent to review.
  sendDiff(file, cx) {
    const pr = this.sel, x = this.diff;
    if (!pr || !x?.raw) return;
    if (x.stale) return this.say("The pull request changed: reading the new diff, send again in a moment.", cx);
    const piece = file == null ? null : x.files[file];
    const prompt = diffPrompt(pr, piece?.path ?? null, piece?.text ?? x.raw);
    cx.spawn((cx) => this.launchAgent(pr, prompt, piece ? `Diff ${piece.path.split("/").pop()}` : `Diff #${pr.number}`, cx));
  }

  setPref(name, value, cx, reload = false) {
    this[name] = value; localStorage.setItem(`onyx-prs.${name}`, typeof value === "boolean" ? (value ? "1" : "") : value);
    this.menu = null; cx.notify();
    if (reload) this.load(cx);
  }

  // ── left: search, toolbar, list ──────────────────────────────────────────────────────────────

  button(t, id, label, on, action, extra) {
    return h_flex().id(id).h(28).px(10).gap(6).items_center().flex_none().rounded(7).border_1().border_color(t.border)
      .text_size(12.5).text_color(on ? t.foreground : t.muted).bg(on ? t.selected : t.background).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(action).child(label)
      .when(extra != null, (el) => el.child(extra));
  }

  primaryButton(t, id, label, action, off = false) {
    return h_flex().id(id).h(28).px(12).gap(6).items_center().flex_none().rounded(7)
      .bg(t.solid ?? t.foreground).text_size(12.5).font_semibold().text_color(t.solid_foreground ?? t.background)
      .when(off, (el) => el.opacity(0.45))
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.opacity(0.92)).on_click(action)).child(label);
  }

  ghostButton(t, id, label, action, icon) {
    return h_flex().id(id).h(28).px(10).gap(6).items_center().flex_none().rounded(7).border_1().border_color(t.border)
      .text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(action).when(icon != null, (el) => el.child(icon)).child(label);
  }

  toolbar(t) {
    const n = (this.state !== "any" ? 1 : 0) + (this.hideDrafts ? 1 : 0);
    const toggle = (m) => (_e, cx) => { this.menu = this.menu === m ? null : m; cx.notify(); };
    return h_flex().flex_none().px(12).pb(8).gap(6).items_center()
      .child(this.button(t, "sort", "↕ Sort", this.menu === "sort", toggle("sort")))
      .child(this.button(t, "filters", "Filters", this.menu === "filters", toggle("filters"),
        n > 0 ? div().px(5).rounded(4).bg(t.hover).text_size(11).text_color(t.muted).child(String(n)) : undefined))
      .child(this.button(t, "scope", this.scope === "repo" ? "This repo" : "All", this.menu === "scope", toggle("scope")))
      .child(div().flex_1())
      .child(div().id("refresh").size(28).flex_none().flex().items_center().justify_center().rounded(7).border_1().border_color(t.border)
        .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Refresh").on_click((_e, cx) => this.load(cx))
        .child(svg("mods/onyx-quota/refresh.svg").size(14).text_color(t.dim).when(this.loading, (el) => el.spin(900))));
  }

  // The header's account dropdown: switch gh's active account, bind a repo's reviews to one, add one.
  accountsMenu(t) {
    const login = this.login || shared(BADGE)?.login || "";
    const list = this.accounts.length ? this.accounts : login ? [{ host: "github.com", login, active: true, ok: true }] : [];
    const row = (id, kids, act) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(5).text_size(12.5).text_color(t.foreground)
      .when(Boolean(act), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => act(cx)))
      .children(kids);
    const mark = (on) => div().w(12).flex_none().text_color(t.accent ?? t.ansi4).child(on ? "✓" : "");
    const label = (text) => div().px(8).pt(6).pb(2).text_size(11).font_semibold().text_color(t.dim).child(text);
    const sep = () => div().mx(6).my(4).h(1).bg(t.border);
    const binds = this.menuRepos.map((repo) => {
      const b = this.bindings[repo.toLowerCase()];
      return b
        ? row(`unbind-${repo}`, [mark(true), div().flex_1().min_w(0).truncate().child(`${repo} → ${b.login}`),
            div().flex_none().text_size(11.5).text_color(t.muted).child("Unbind")], (cx) => this.bind(repo, null, cx))
        : row(`bind-${repo}`, [mark(false), div().flex_1().min_w(0).truncate().text_color(login ? t.foreground : t.dim)
            .child(`Review ${repo} only as ${login || "…"}`)], login ? (cx) => this.bind(repo, login, cx) : null);
    });
    return v_flex().flex_none().mx(12).mb(8).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.chrome)
      .child(label("GitHub accounts"))
      .when(!list.length, (el) => el.child(div().px(8).py(4).text_size(12).text_color(t.dim).child("Reading gh auth status…")))
      .children(list.map((a, i) => row(`acct-${i}`, [mark(a.active), avatar(t, a.login, 16),
        div().flex_1().min_w(0).truncate().child(a.login),
        div().flex_none().text_size(11.5).text_color(a.ok ? t.dim : t.ansi1).child(!a.ok ? "signed out" : a.host === "github.com" ? (a.active ? "active" : "") : a.host)],
        a.active || !a.ok ? null : (cx) => this.switchAccount(a, cx))))
      .when(binds.length > 0, (el) => el.child(sep()).child(label("Bind to this account")).children(binds))
      .child(sep())
      .child(row("acct-add", [mark(false), div().flex_1().text_color(t.muted).child("Add an account… (gh auth login)")], (cx) => {
        this.menu = null;
        run("layout.select", { stack: "view", child: "main" });
        run("tab.new", { name: "gh auth login", argv: ["gh", "auth", "login"] });
        cx.notify();
      }));
  }

  menuView(t) {
    const rows = {
      sort: SORTS.map(([id, label]) => [label, this.sort === id, (cx) => this.setPref("sort", id, cx)]),
      scope: [["All repositories", this.scope === "all", (cx) => this.setPref("scope", "all", cx, true)],
        ["Focused folder's repo", this.scope === "repo", (cx) => this.setPref("scope", "repo", cx, true)]],
      filters: [...[["open", "Open"], ["merged", "Merged"], ["closed", "Closed"], ["any", "Any state"]]
        .map(([id, label]) => [label, this.state === id, (cx) => this.setPref("state", id, cx, true)]),
        ["Hide drafts", this.hideDrafts, (cx) => this.setPref("hideDrafts", !this.hideDrafts, cx)]],
    }[this.menu];
    return v_flex().flex_none().mx(12).mb(8).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.chrome)
      .children(rows.map(([label, on, act], i) => h_flex().id(`menu-${i}`).h(26).px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => act(cx)).text_size(12.5).text_color(t.foreground)
        .child(div().w(12).flex_none().text_color(t.accent ?? t.ansi4).child(on ? "✓" : "")).child(label)));
  }

  prRow(t, pr, on) {
    const color = pr.state === "MERGED" ? t.ansi5 : pr.state === "CLOSED" ? t.ansi1 : pr.draft ? (t.ansi8 ?? t.dim) : t.ansi2;
    const icon = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "pr";
    const check = { pass: ["done", t.ansi2], fail: ["cross", t.ansi1], pending: ["idle", t.ansi3] }[pr.checks];
    const fail = pr.checks === "fail";
    return h_flex().h(ROW_H - 2).mx(8).px(10).gap(10).items_start().rounded(6).cursor_pointer().pt(8)
      .border_1().border_color(on ? t.border : fail ? t.ansi1 + "55" : (t.chrome ?? t.background))
      .bg(on ? (t.raised ?? t.selected) : fail ? t.ansi1 + "12" : t.chrome).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .child(div().pt(2).child(ico(icon, color, 15)))
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_none().font_family(MONO).text_size(12).text_color(t.muted).child(`#${pr.number}`))
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(pr.title))
          .when(Boolean(check), (el) => el.child(ico(check[0], check[1], 13))))
        .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.muted)
          .child(avatar(t, pr.author, 14))
          .child(div().flex_1().min_w(0).truncate().child(`${pr.author} · ${pr.repo}`))
          .child(h_flex().flex_none().gap(4).font_family(MONO).text_size(11)
            .child(div().text_color(t.ansi2).child(`+${pr.add}`)).child(div().text_color(t.ansi1).child(`-${pr.del}`)))
          .child(div().flex_none().text_color(t.dim).child(ago(pr.updated)))));
  }

  listSkeleton(t) {
    return v_flex().flex_1().px(20).py(16).gap(14)
      .children([0, 1, 2, 3].map((i) => v_flex().gap(8)
        .child(h_flex().gap(8).items_center().child(skeleton(t, 72)).child(skeleton(t, 28)))
        .child(skeleton(t, i % 2 ? 220 : 260))
        .child(skeleton(t, 140))));
  }

  listView(t) {
    const entries = [];
    const attention = t.blocked ?? t.ansi3;
    for (const g of this.groups()) {
      const urgent = g.id === "review";
      entries.push({ key: `h-${g.id}`, h: HEAD_H, el: () => h_flex().h(HEAD_H).px(20).gap(8).items_center().text_size(12).font_semibold()
        .text_color(urgent ? attention : t.muted)
        .child(g.label)
        .child(div().px(6).py(2).rounded(4).text_size(11).font_semibold()
          .bg(urgent ? attention + "26" : t.hover)
          .text_color(urgent ? attention : t.foreground)
          .child(String(g.count))) });
      for (const pr of g.prs) entries.push({ key: `${g.id}-${pr.key}`, pr, h: ROW_H, el: () => div().h(ROW_H).child(this.prRow(t, pr, this.sel?.key === pr.key)) });
    }
    if (!entries.length) {
      if (this.err) return div().px(20).py(12).text_size(12.5).text_color(t.ansi1).child(this.err);
      if (this.loading || !this.data) return this.listSkeleton(t);
      const tip = this.query.trim()
        ? "Nothing matches. Try another word, or label:bug."
        : this.hideDrafts
          ? "No open pull requests (drafts hidden)."
          : "No pull requests here. Switch All / This repo, or clear Filters.";
      return div().px(20).py(16).gap(6).text_size(12.5).text_color(t.dim).child(tip);
    }
    return div().relative().flex_1().min_h(0)
      .child(v_virtual_list("prs-rows", entries.length, entries.map((e) => e.h), (i) => entries[i].key,
        (range) => entries.slice(range.start, range.end).map((e) => e.el())).track_scroll(this.scroll).size_full()
        .on_item_click((key, cx) => { const pr = entries.find((e) => e.key === key)?.pr; if (pr) this.pick(pr, cx); }))
      .child(Scrollbar.vertical("prs-rows").absolute().inset_0());
  }

  // ── right: the picked pull request ───────────────────────────────────────────────────────────

  chip(t, label, color) {
    return h_flex().h(22).px(8).gap(5).items_center().flex_none().rounded(6).border_1().border_color(t.border).text_size(12).text_color(color ?? t.muted).child(label);
  }

  composeBar(t) {
    const label = this.compose === "changes" ? "Request changes" : "Comment";
    return v_flex().flex_none().px(20).py(12).gap(8).border_t_1().border_color(t.border).bg(t.chrome)
      .child(div().text_size(12).font_semibold().text_color(t.muted).child(label))
      .child(h_flex().h(34).px(10).gap(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.input ?? t.background)
        .child(Input.new(this.composeInput).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .child(h_flex().gap(8).items_center()
        .child(this.primaryButton(t, "compose-send", this.busy.review ? "Sending…" : "Send", (_e, cx) => {
          const body = this.composeInput.value().trim();
          cx.spawn((cx) => this.doReview(this.compose, body, cx));
        }, this.composeEmpty || Boolean(this.busy.review)))
        .child(this.ghostButton(t, "compose-cancel", "Cancel", (_e, cx) => { this.compose = null; cx.notify(); })));
  }

  detailView(t) {
    const pr = this.sel, d = this.detail;
    if (!pr) {
      return div().flex_1().flex().items_center().justify_center().px(24)
        .child(v_flex().gap(6).items_center()
          .child(div().text_size(13).text_color(t.muted).child("Pick a pull request"))
          .child(div().text_size(12).text_color(t.dim).child("Review requested sits on top when something needs you.")));
    }
    const merged = pr.state === "MERGED", closed = pr.state === "CLOSED";
    const stateColor = merged ? t.ansi5 : closed ? t.ansi1 : pr.draft ? t.muted : t.ansi2;
    const stateWord = merged ? "Merged" : closed ? "Closed" : pr.draft ? "Draft" : "Open";
    let failed = 0, running = 0, skipped = 0;
    for (const c of d?.checks ?? []) {
      if (c.outcome === "fail") failed++;
      else if (c.outcome === "pending") running++;
      else if (c.outcome === "skip") skipped++;
    }
    const checkText = !d ? ["Loading checks…", t.muted] : d.error ? ["Checks unavailable", t.ansi1]
      : !d.checks.length ? ["No checks", t.muted] : failed ? [`${failed} failing`, t.ansi1]
      : running ? [`${running} running`, t.ansi3]
      : skipped ? ["Checks completed", t.muted] : ["All checks passed", t.ansi2];
    const cmd = `gh pr checkout ${pr.number}`;
    const flat = (el) => el.border_b_1().border_color(t.border);
    const open = !merged && !closed;
    const attention = t.blocked ?? t.ansi3;
    const want = this.mismatch(pr);
    const wantAcct = want ? this.accounts.find((a) => a.ok && a.login.toLowerCase() === want.toLowerCase()) : null;
    const reviewed = Boolean(d?.timeline?.some((e) => e.kind === "review"));

    const branch = (label, value) => v_flex().flex_1().min_w(0).gap(4)
      .child(div().text_size(11).font_semibold().text_color(t.muted).child(label))
      .child(div().id(`branch-${label.toLowerCase()}`).min_w(0).truncate().font_family(MONO).text_size(12.5).text_color(t.foreground)
        .when(Boolean(value), (el) => el.tooltip(value)).child(value ?? (d?.error ? "Unavailable" : "Loading…")));
    const head = v_flex().flex_none().px(20).pt(16).pb(16).gap(12)
      .child(h_flex().gap(8).items_center()
        .child(h_flex().id("repo-link").flex_1().min_w(0).gap(4).items_center().cursor_pointer().text_size(12.5).text_color(t.muted).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => cx.open_url(pr.url)).child(div().min_w(0).truncate().child(`${pr.repo} #${pr.number}`)).child(ico("external", t.dim, 11)))
        .child(h_flex().h(24).px(8).gap(5).items_center().flex_none().rounded(5).border_1().border_color(t.border).text_size(12).text_color(stateColor)
          .child(ico(merged ? "merged" : closed ? "closed" : pr.draft ? "draft" : "pr", stateColor, 12)).child(stateWord))
        .when(open, (el) => el
          .child(this.ghostButton(t, "checkout-wt", this.busy.worktree ? "Making worktree…" : "In worktree", (_e, cx) => this.checkoutWorktree(cx),
            ico("worktree", t.dim, 13)).tooltip("Check out in a new git worktree, opened as its own space: your checkout stays as it is"))
          .child(this.primaryButton(t, "checkout", "Check out", (_e, cx) => this.checkout(cx)))))
      .child(div().text_size(17).font_semibold().text_color(t.foreground).line_height(1.3).child(pr.title))
      .when(Boolean(want), (el) => el.child(h_flex().px(10).py(6).gap(8).items_center().rounded(6).border_1()
        .border_color(wash(attention, "66")).bg(wash(attention, "14")).text_size(12)
        .child(div().flex_1().min_w(0).text_color(attention)
          .child(`${pr.repo} is bound to ${want}, gh is ${this.login}: reviews wait until you switch${wantAcct ? "" : " (sign in with gh auth login)"}.`))
        .when(Boolean(wantAcct), (el) => el.child(this.ghostButton(t, "switch-bound", `Switch to ${want}`, (_e, cx) => this.switchAccount(wantAcct, cx))))))
      .child(h_flex().gap(8).flex_wrap().items_center().text_size(12.5)
        .child(avatar(t, pr.author, 18)).child(div().min_w(0).truncate().text_color(t.foreground).child(pr.author))
        .child(div().min_w(0).truncate().text_color(t.muted).child(`updated ${ago(pr.updated)}`))
        .child(h_flex().id("cmd").h(28).px(8).gap(6).items_center().flex_none().rounded(5).border_1().border_color(t.border)
          .font_family(MONO).text_size(12).text_color(t.muted).cursor_pointer().tooltip("Copy checkout command")
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.write_to_clipboard(cmd); this.say(`Copied ${cmd}`, cx); })
          .child(cmd).child(div().font_family(MONO).text_color(t.foreground).child("Copy"))))
      .child(h_flex().min_w(0).p(12).gap(12).items_center().rounded(6).border_1().border_color(t.border).bg(t.chrome)
        .child(branch("Base", d?.base))
        .child(div().flex_none().text_size(16).text_color(t.foreground).child("←"))
        .child(branch("Head", d?.head)))
      .child(h_flex().gap(10).items_center().text_size(12).text_color(t.muted)
        .child(div().child(`${pr.files} file${pr.files === 1 ? "" : "s"}`))
        .child(div().font_family(MONO).text_color(t.ansi2).child(`+${pr.add}`))
        .child(div().font_family(MONO).text_color(t.ansi1).child(`-${pr.del}`))
        .when(Boolean(d?.comments), (el) => el.child(div().child(`${d.comments} comment${d.comments === 1 ? "" : "s"}`))))
      .child(h_flex().gap(6).flex_wrap().items_center()
        .child(this.ghostButton(t, "open-gh", "Open on GitHub", (_e, cx) => cx.open_url(pr.url)))
        .child(this.ghostButton(t, "copy-url", "Copy URL", (_e, cx) => { cx.write_to_clipboard(pr.url); this.say("Copied URL", cx); }))
        .when(open, (el) => el
          .child(this.ghostButton(t, "approve", this.busy.review === "approve" ? "Approving…" : "Approve", (_e, cx) => this.reviewAction("approve", cx)))
          .child(this.ghostButton(t, "comment", "Comment", (_e, cx) => this.reviewAction("comment", cx)))
          .child(this.ghostButton(t, "changes", "Request changes", (_e, cx) => this.reviewAction("changes", cx))))
        .child(this.ghostButton(t, "ask-agent", "Ask agent", (_e, cx) => this.askAgent(cx)))
        .when(failed > 0, (el) => el.child(this.ghostButton(t, "fix-ci", this.busy.ci ? "Reading logs…" : `Fix CI · ${failed}`,
          (_e, cx) => this.fixCI(cx), ico("cross", t.ansi1, 12)).tooltip("Hand an agent the failing checks' logs to diagnose and fix")))
        .when(open && reviewed, (el) => el.child(this.ghostButton(t, "address-reviews", this.busy.reviews ? "Reading reviews…" : "Address reviews",
          (_e, cx) => this.addressReviews(cx)).tooltip("Hand an agent the unresolved review comments as a checklist"))))
      .when(Boolean(this.note), (el) => el.child(div().text_size(12).text_color(this.noteErr ? t.ansi1 : t.muted).child(this.note)));

    const tabs = flat(h_flex().flex_none().px(20).gap(4).flex_wrap().items_center())
      .children([["summary", "Summary"], ["timeline", "Timeline"], ["code", "Code"]].map(([id, label]) =>
        div().id(`tab-${id}`).h(38).px(12).flex().items_center().border_b_2()
          .border_color(this.tab === id ? (t.accent ?? t.ansi4) : t.background)
          .text_size(13).font_semibold().cursor_pointer()
          .text_color(this.tab === id ? t.foreground : t.muted)
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.setTab(id, cx)).child(label)))
      .child(div().flex_1())
      .child(h_flex().gap(6).items_center().text_size(12).text_color(checkText[1])
        .when(Boolean(d?.checks?.length), (el) => el.child(ico(failed ? "cross" : running || skipped ? "idle" : "done", checkText[1], 13))).child(checkText[0]));

    const body = !d ? v_flex().p(20).gap(12).child(skeleton(t, 180)).child(skeleton(t, 260)).child(skeleton(t, 120))
      : d.error ? div().p(20).text_size(12.5).text_color(t.ansi1).child(d.error)
      : this.tab === "timeline" ? this.timelineView(t, d) : this.tab === "code" ? this.codeView(t) : this.summaryView(t, d);
    return v_flex().flex_1().min_w(0).h_full().child(head).child(tabs).child(body)
      .when(Boolean(this.compose), (el) => el.child(this.composeBar(t)));
  }

  summaryView(t, d) {
    const field = (label, kids) => v_flex().gap(8)
      .child(div().text_size(12).font_semibold().text_color(t.muted).child(label))
      .child(h_flex().gap(6).flex_wrap().items_center().children(kids.length ? kids : [div().text_size(12.5).text_color(t.dim).child("None")]));
    const word = { APPROVED: "approved", CHANGES_REQUESTED: "changes requested", COMMENTED: "commented", PENDING: "requested" };
    const dot = { APPROVED: t.ansi2, CHANGES_REQUESTED: t.ansi1 };
    return v_flex().id("summary").flex_1().min_h(0).overflow_y_scrollbar().px(20).py(20).gap(20)
      .child(field("Reviewers", d.reviewers.map((r) => this.chip(t, `${r.name} · ${word[r.state] ?? r.state.toLowerCase()}`, dot[r.state]))))
      .child(field("Labels", d.labels.map((l) => h_flex().h(22).px(8).gap(6).items_center().rounded(6).border_1().border_color(t.border).text_size(12).text_color(t.muted)
        .child(div().size(7).rounded_full().bg(`#${l.color}`)).child(l.name))))
      .child(v_flex().gap(8)
        .child(div().text_size(12).font_semibold().text_color(t.muted).child("Description"))
        .child(d.body.trim()
          ? TextView.markdown(`md-${this.sel.key}`, d.body).selectable(true).text_size(13.5).text_color(t.foreground).on_link_click((url, cx) => cx.open_url(url))
          : div().text_size(12.5).text_color(t.dim).child("No description provided.")))
      .child(v_flex().gap(8)
        .child(div().text_size(12).font_semibold().text_color(t.muted).child(`Checks${d.checks.length ? ` · ${d.checks.length}` : ""}`))
        .when(!d.checks.length, (el) => el.child(div().text_size(12.5).text_color(t.dim).child("No checks reported.")))
        .children(d.checks.map((c, i) => {
          const [icon, color] = { pass: ["done", t.ansi2], fail: ["cross", t.ansi1], pending: ["idle", t.ansi3], skip: ["idle", t.dim] }[c.outcome];
          return h_flex().id(`check-${i}`).h(28).gap(8).items_center().text_size(12.5).text_color(t.foreground).when(Boolean(c.url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => cx.open_url(c.url)))
            .child(ico(icon, color, 13)).child(div().min_w(0).truncate().child(c.name));
        })));
  }

  timelineView(t, d) {
    const said = { COMMENTED: "reviewed", APPROVED: "approved", CHANGES_REQUESTED: "requested changes", DISMISSED: "had a review dismissed" };
    if (!d.timeline.length) return div().p(20).text_size(12.5).text_color(t.dim).child("Nothing yet.");
    return v_flex().id("timeline").flex_1().min_h(0).overflow_y_scrollbar().px(20).py(20).gap(20)
      .children(d.timeline.map((e, i) => {
        const what = e.kind === "comment" ? "commented" : e.kind === "review" ? said[e.state] ?? "reviewed" : e.kind === "commit" ? `committed: ${e.text}` : "merged this pull request";
        return h_flex().gap(10).items_start()
          .child(e.kind === "commit" || e.kind === "merged" ? div().size(18).flex_none().flex().items_center().justify_center().child(ico(e.kind === "merged" ? "merged" : "branch", e.kind === "merged" ? t.ansi5 : t.dim, 13)) : avatar(t, e.who, 18))
          .child(v_flex().flex_1().min_w(0).gap(6)
            .child(h_flex().gap(6).text_size(12.5).child(div().text_color(t.foreground).child(e.who ?? "")).child(div().min_w(0).truncate().text_color(t.muted).child(what))
              .child(div().flex_1()).child(div().flex_none().text_color(t.dim).child(ago(e.at))))
            .when(Boolean(e.text?.trim()) && (e.kind === "comment" || e.kind === "review"), (el) => el.child(
              TextView.markdown(`tl-${this.sel.key}-${i}`, e.text).selectable(true).text_size(13).text_color(t.foreground).on_link_click((url, cx) => cx.open_url(url)))));
      }));
  }

  toggleFile(i, cx) {
    if (this.collapsed.has(i)) this.collapsed.delete(i); else this.collapsed.add(i);
    cx.notify();
  }

  foldAll(cx) {
    this.collapsed = this.collapsed.size ? new Set() : new Set(this.diff?.files?.map((_f, i) => i) ?? []);
    cx.notify();
  }

  // Pick a file in the sidebar: it opens, and the diff scrolls so its header sits at the top.
  // scroll_to_item brings a row to the *near* edge: going down, aim at the last row that fits below the header.
  focusFile(i, cx) {
    this.codeFile = i;
    this.collapsed.delete(i);
    const rows = visibleRows(this.diff?.rows ?? [], this.collapsed);
    const at = rows.findIndex((r) => r.t === "file" && r.file === i);
    if (at < 0) {
      this.say("That file is past the in-app diff limit: Send file still sends it, GitHub shows it.", cx);
      return cx.notify();
    }
    const height = (r) => (r.t === "file" ? FILE_H : DIFF_H);
    let top = 0;
    for (let k = 0; k < at; k++) top += height(rows[k]);
    const view = this.dscroll.viewport_size().height;
    let target = at;
    if (view > 0 && top > this.dscroll.offset().y) {
      let used = height(rows[at]);
      while (target + 1 < rows.length && used + height(rows[target + 1]) <= view) used += height(rows[++target]);
    }
    this.dscroll.scroll_to_item(target);
    cx.notify();
  }

  progressKey() { return `onyx-prs.viewed.v1:${this.sel.key}`; }

  // Fingerprint the full file patch, not just the rows drawn in the viewer.
  fileVersion({ text }) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b, 33) ^ c;
    }
    return `${text.length}:${a >>> 0}:${b >>> 0}`;
  }

  readViewed(files) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(this.progressKey())); } catch { return new Set(); }
    if (!saved || typeof saved !== "object") return new Set();
    return new Set(files.filter((f) => Object.hasOwn(saved, f.path) && saved[f.path] === this.fileVersion(f)).map((f) => f.path));
  }

  toggleViewed(i, diff, cx) {
    if (this.diff !== diff || diff.stale || !diff.files[i]) return;
    const path = diff.files[i].path;
    if (!diff.viewed.delete(path)) diff.viewed.add(path);
    localStorage.setItem(this.progressKey(), JSON.stringify(Object.fromEntries(
      diff.files.filter((f) => diff.viewed.has(f.path)).map((f) => [f.path, this.fileVersion(f)]))));
    cx.notify();
  }

  nextUnviewed(diff, cx) {
    if (this.diff !== diff || diff.stale) return;
    for (let offset = 1; offset <= diff.files.length; offset++) {
      const i = ((this.codeFile ?? -1) + offset) % diff.files.length;
      if (!diff.viewed.has(diff.files[i].path)) { this.focusFile(i, cx); return; }
    }
  }

  codeView(t) {
    const x = this.diff;
    if (!x || x.loading) return v_flex().p(20).gap(10).child(skeleton(t, 200)).child(skeleton(t, 280)).child(skeleton(t, 160));
    if (x.error) return div().p(20).text_size(12.5).text_color(t.ansi1).child(x.error);
    const files = x.files;
    if (!files.length) return div().p(20).text_size(12.5).text_color(t.dim).child("No diff to show.");
    const rows = visibleRows(x.rows, this.collapsed);
    const langs = files.map((f) => langOf(f.path));
    const tint = { kw: t.ansi5, str: t.ansi6, num: t.ansi4, com: t.dim };
    const picked = this.codeFile != null ? files[this.codeFile] : null;
    const add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0);
    const counts = (a, r, size) => h_flex().flex_none().gap(4).font_family(MONO).text_size(size)
      .child(div().text_color(t.ansi2).child(`+${a}`)).child(div().text_color(t.ansi1).child(`-${r}`));
    const small = (id, label, act, tip) => h_flex().id(id).h(24).px(8).gap(5).items_center().flex_none().rounded(6).border_1().border_color(t.border)
      .text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip)).on_click(act).child(label);

    // Rows are drawn inside the list's layout pass: no handlers here (clicks go through on_item_click).
    const num = (v) => div().w(GUTTER).flex_none().pr(8).flex().justify_end().text_size(11).text_color(t.dim).child(v == null ? "" : String(v));
    const el = (r) => {
      if (r.t === "file") {
        const f = files[r.file] ?? r;
        return h_flex().h(FILE_H).px(12).gap(8).items_center().border_b_1().border_color(t.border).cursor_pointer()
          .bg(this.codeFile === r.file ? (t.raised ?? t.selected) : t.chrome)
          .child(chev(!this.collapsed.has(r.file), t.muted))
          .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(12.5).text_color(t.foreground).child(r.path))
          .child(counts(f.add, f.del, 11.5));
      }
      if (r.t === "hunk" || r.t === "note") {
        return h_flex().h(DIFF_H).pl(GUTTER * 2 + 14).pr(12).items_center().bg(t.hover).font_family(MONO).text_size(11.5).text_color(t.dim)
          .child(div().min_w(0).truncate().child(r.text));
      }
      const [bg, sign, signColor] = r.t === "add" ? [wash(t.ansi2, "24"), "+", t.ansi2] : r.t === "del" ? [wash(t.ansi1, "26"), "-", t.ansi1] : [null, "", t.dim];
      return h_flex().h(DIFF_H).items_center().font_family(MONO).text_size(12).when(Boolean(bg), (e) => e.bg(bg))
        .child(num(r.o)).child(num(r.n))
        .child(div().w(14).flex_none().text_color(signColor).child(sign))
        .child(h_flex().flex_1().min_w(0).overflow_hidden().pr(12).text_color(r.t === "ctx" ? t.muted : t.foreground)
          .children(tokens(r.text.replace(/\t/g, "    "), langs[r.file]).map((k) =>
            div().flex_none().whitespace_nowrap().when(k.k !== "txt", (e) => e.text_color(tint[k.k])).child(k.s))));
    };

    const bar = h_flex().flex_none().px(12).py(6).gap(6).flex_wrap().items_center().border_b_1().border_color(t.border).bg(t.chrome)
      .child(div().text_size(12).font_semibold().text_color(t.muted).child(x.stale ? "Refreshing diff…" : `${x.viewed.size}/${files.length} viewed`))
      .when(!x.stale && x.viewed.size < files.length, (e) => e.child(small("code-next-unviewed", "Next unviewed",
        (_e, cx) => this.nextUnviewed(x, cx), "Jump to the next unviewed file, wrapping at the end")))
      .child(counts(add, del, 11.5))
      .child(div().flex_1())
      .child(small("code-fold", this.collapsed.size ? "Expand all" : "Collapse all", (_e, cx) => this.foldAll(cx)))
      .when(Boolean(picked), (el) => el.child(small("code-send-file", "Send file to agent", (_e, cx) => this.sendDiff(this.codeFile, cx),
        `Hand an agent the diff of ${picked.path}`)))
      .child(small("code-send", "Send diff to agent", (_e, cx) => this.sendDiff(null, cx), "Hand an agent this pull request's whole diff"))
      .child(small("code-gh", "GitHub", (_e, cx) => cx.open_url(`${this.sel.url}/files`), "Open the diff on GitHub"));

    const side = v_flex().w(220).flex_none().h_full().border_r_1().border_color(t.border).bg(t.chrome)
      .child(v_flex().id("code-files").flex_1().min_h(0).overflow_y_scrollbar().py(6)
        .children(files.map((f, i) => {
          const on = this.codeFile === i;
          return h_flex().id(`file-${i}`).h(26).pl(6).pr(10).gap(4).items_center().cursor_pointer().text_size(11.5)
            .bg(on ? (t.raised ?? t.selected) : t.chrome).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
            .tooltip(f.path).on_click((_e, cx) => this.focusFile(i, cx))
            .child(div().id(`fold-${i}`).size(18).flex_none().flex().items_center().justify_center().rounded(4)
              .hover((s) => s.bg(t.selected)).tooltip(this.collapsed.has(i) ? "Expand" : "Collapse")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); this.toggleFile(i, cx); })
              .child(chev(!this.collapsed.has(i), t.dim, 11)))
            .child(div().flex_1().min_w(0).truncate().font_family(MONO).child(f.path.split("/").pop()))
            .child(counts(f.add, f.del, 10.5))
            .when(!x.stale, (e) => e.child(div().id(`viewed-${i}`).size(18).flex_none().flex().items_center().justify_center()
              .rounded(4).role("button").text_color(x.viewed.has(f.path) ? t.ansi2 : t.muted)
              .accessibility_label(`${x.viewed.has(f.path) ? "Mark unviewed" : "Mark viewed"}: ${f.path}`)
              .tooltip(x.viewed.has(f.path) ? "Mark unviewed" : "Mark viewed").hover((s) => s.bg(t.selected))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); this.toggleViewed(i, x, cx); })
              .child(x.viewed.has(f.path) ? "✓" : "○")));
        })));

    return v_flex().flex_1().min_h(0).min_w(0)
      .child(bar)
      // The list needs a definite height: the row stretches its children and the list fills its box absolutely.
      .child(h_flex().flex_1().min_h(0).min_w(0).items_stretch()
        .child(side)
        .child(div().relative().flex_1().min_w(0).min_h(0)
          .child(v_virtual_list("prs-diff", rows.length, rows.map((r) => (r.t === "file" ? FILE_H : DIFF_H)),
            (i) => (rows[i].t === "file" ? `f${rows[i].file}` : `r${rows[i].k}`),
            (range) => rows.slice(range.start, range.end).map(el)).track_scroll(this.dscroll).absolute().inset_0()
            .on_item_click((key, cx) => {
              if (key[0] === "f") { const i = Number(key.slice(1)); this.codeFile = i; this.toggleFile(i, cx); return; }
              const r = x.rows[Number(key.slice(1))];
              if (r && this.codeFile !== r.file) { this.codeFile = r.file; cx.notify(); }
            }))
          .child(Scrollbar.vertical("prs-diff").absolute().inset_0())));
  }

  close() {
    if (this.issueFlow) this.issueFlow.closed = true;
  }

  render(_cx) {
    if (this.issueLauncher) return issueLauncher();
    if (this.issueFlow) return this.issueFlow.render();
    const t = theme();
    // Never call load()/cx.notify() here — Herdr rejects notify during render.
    // Queue a refresh; the 250 ms timer in init() runs it.
    const on = this.shown();
    // Re-entering the page: refresh quietly when we already have rows to show.
    if (on && !this.wasShown && (this.detailStale || Date.now() - this.loadedAt > 12000)) this.pendingLoad = { quiet: Boolean(this.data) };
    this.wasShown = on;
    const active = window()?.active !== false;
    if (active && !this.wasActive && Date.now() - this.loadedAt > 20000) this.pendingLoad = { quiet: true };
    this.wasActive = active;
    const login = this.login || shared(BADGE)?.login || "";
    const attention = t.blocked ?? t.ansi3;
    const want = this.mismatch(this.sel);
    const acctOpen = this.menu === "accounts";
    return h_flex().id("onyx-prs").size_full().min_w(0).rounded(8).overflow_hidden().bg(t.background).text_size(13)
      .child(v_flex().w("36%").min_w(260).max_w(430).flex_shrink(1).h_full().border_r_1().border_color(t.border).bg(t.chrome)
        .child(h_flex().h(48).flex_none().px(20).gap(8).items_center()
          .child(div().flex_1().text_size(14).font_semibold().text_color(t.foreground).child("Pull requests"))
          .when(Boolean(login) || this.accounts.length > 0, (el) => el.child(h_flex().id("gh-user").h(24).px(8).gap(5).items_center().rounded(6).border_1()
            .border_color(want ? attention : t.border).bg(acctOpen ? t.selected : t.chrome).cursor_pointer().hover((s) => s.bg(t.hover))
            .tooltip(want ? `${this.sel.repo} is bound to ${want}` : `gh account ${login}: switch, or bind a repo to it`)
            .on_click((_e, cx) => this.openAccounts(cx))
            .when(Boolean(want), (el) => el.child(div().size(6).flex_none().rounded_full().bg(attention)))
            .child(div().max_w(140).truncate().text_size(11.5).text_color(t.muted).child(this.busy.switch ? "Switching…" : login || "gh"))
            .child(chev(acctOpen, t.dim, 11)))))
        .when(acctOpen, (el) => el.child(this.accountsMenu(t)))
        .child(h_flex().flex_none().mx(12).mb(8).h(34).px(10).gap(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.input ?? t.background)
          .child(ico("search", t.dim, 14)).child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
        .child(this.toolbar(t))
        .when(Boolean(this.menu) && !acctOpen, (el) => el.child(this.menuView(t)))
        .child(this.listView(t)))
      .child(this.detailView(t));
  }
}
