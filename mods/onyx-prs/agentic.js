// What the PR page hands a coding agent (Ask agent, Fix CI, Address reviews, Send diff) and the
// parsing behind it. Pure (no Herdr imports): tests/onyx-prs.test.mjs loads it as text.

export const PROMPT_MAX = 24000; // characters; past this the agent is told how to read the rest itself
export const LOG_LINES = 80; // per failing job
export const THREADS_QUERY = "query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){" +
  "reviewThreads(first:100){nodes{isResolved isOutdated path line originalLine comments(first:20){nodes{author{login} body url}}}}" +
  " reviews(last:20,states:CHANGES_REQUESTED){nodes{author{login} body url}}}}}";

// A GitHub Actions details URL -> { run, job } (job null for a whole run), else null (another CI).
export function actionsIds(url) {
  const m = /\/actions\/runs\/(\d+)(?:\/job(?:s)?\/(\d+))?/.exec(url ?? "");
  return m ? { run: m[1], job: m[2] ?? null } : null;
}

// `gh run view --log-failed` -> up to `max` lines ending at the last `##[error]` (the post-job cleanup
// after it is noise), else its last `max` lines; without the "job<TAB>step<TAB>" prefix, timestamps,
// colour codes (real ESC or GitHub's literal "^[") and runner bookkeeping lines.
export function tailLog(text, max = LOG_LINES) {
  const lines = String(text ?? "").replace(/(?:\x1b|\^\[)\[[0-9;]*m/g, "").split("\n").map((l) => {
    const parts = l.split("\t");
    const body = parts.length >= 3 ? parts.slice(2).join("\t") : l;
    return body.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\r$/, "");
  }).filter((l) => !/^##\[(endgroup|start-action|end-action)\b/.test(l));
  let end = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes("##[error]")) { end = i + 1; break; }
  while (end && !lines[end - 1].trim()) end--;
  const start = Math.max(0, end - max);
  return [...(start > 0 ? ["…"] : []), ...lines.slice(start, end)].join("\n");
}

// The review-threads query -> unresolved threads ({ path, line, outdated, comments: [{ who, body, url }] })
// and the bodies of reviews that asked for changes.
export function parseThreads(json) {
  const pr = JSON.parse(json)?.data?.repository?.pullRequest;
  const comment = (c) => ({ who: c?.author?.login ?? "ghost", body: String(c?.body ?? "").trim(), url: c?.url ?? "" });
  const threads = (pr?.reviewThreads?.nodes ?? []).filter((t) => t && !t.isResolved).map((t) => ({
    path: t.path ?? "", line: t.line ?? t.originalLine ?? null, outdated: Boolean(t.isOutdated),
    comments: (t.comments?.nodes ?? []).map(comment).filter((c) => c.body),
  })).filter((t) => t.comments.length);
  const asks = (pr?.reviews?.nodes ?? []).map(comment).filter((r) => r.body);
  return { threads, asks };
}

export function clip(text, max) {
  return text.length <= max ? { text, cut: false } : { text: text.slice(0, max).replace(/\n[^\n]*$/, "") + "\n…", cut: true };
}

const quote = (body, max = 1500, pad = "   ") => clip(body, max).text.split("\n").map((l) => `${pad}> ${l}`).join("\n");
const header = (pr, d, verb) => [
  `${verb} pull request ${pr.repo}#${pr.number}: ${pr.title}`,
  pr.url,
  ...(d?.head ? [`Branch: ${d.head} → ${d.base}`] : []),
];
const onBranch = (pr, d) =>
  `Work on the PR branch: run \`gh pr checkout ${pr.number} -R ${pr.repo}\` first unless this checkout is already on \`${d?.head ?? "it"}\`.`;
const steps = (list) => ["", "What to do:", ...list.map((s, i) => `${i + 1}. ${s}`)]; // a tail for fit()

export function askPrompt(pr) {
  return [...header(pr, null, "Review GitHub"), "",
    `Use \`gh pr view ${pr.number} -R ${pr.repo}\` and \`gh pr diff ${pr.number} -R ${pr.repo}\`. ` +
    "Focus on correctness, security, and missing tests. Summarize findings as a checklist."].join("\n");
}

// failures: [{ name, url, workflow, log, why }] for the failing checks fetched; `total` how many fail.
export function ciPrompt(pr, d, failures, total = failures.length) {
  const out = [...header(pr, d, "Fix the failing CI on"), "", `${total} failing check${total === 1 ? "" : "s"}:`];
  const share = Math.floor((PROMPT_MAX - 2500) / Math.max(1, failures.length));
  failures.forEach((f, i) => {
    out.push("", `### ${i + 1}. ${f.name}${f.workflow ? ` (${f.workflow})` : ""}`);
    if (f.url) out.push(f.url);
    if (f.log) out.push("Failed steps, last lines of the log:", "```text", f.log.length > share ? "…" + f.log.slice(-share) : f.log, "```");
    else out.push(`No log fetched (${f.why || "not available"}). Open the link, or run \`gh pr checks ${pr.number} -R ${pr.repo}\`.`);
  });
  if (total > failures.length) out.push("", `${total - failures.length} more failing: \`gh pr checks ${pr.number} -R ${pr.repo}\` lists them.`);
  return fit(out.join("\n"), steps([
    onBranch(pr, d),
    "Find the root cause from the logs, and reproduce it locally with the same command where you can.",
    "Fix the cause. Do not skip, disable or loosen tests or checks to make them pass.",
    `Run the failing commands again, then commit and push to \`${d?.head ?? "the PR branch"}\`.`,
    "Summarize what failed, why, and what you changed.",
  ]), `\`gh run view <run-id> --log-failed -R ${pr.repo}\` shows the full logs.`);
}

export function reviewPrompt(pr, d, { threads, asks }) {
  const out = [...header(pr, d, "Address the unresolved review comments on"), "", `Checklist (${threads.length}):`];
  threads.forEach((t, i) => {
    const [first, ...replies] = t.comments;
    const where = t.path ? `\`${t.path}${t.line ? `:${t.line}` : ""}\`${t.outdated ? " (outdated)" : ""}` : "General";
    out.push(`- [ ] ${i + 1}. ${where} — @${first.who}:`, quote(first.body));
    for (const r of replies) out.push(`   ↳ @${r.who}:`, quote(r.body, 800, "     "));
  });
  if (asks.length) {
    out.push("", "Reviews that asked for changes:");
    for (const a of asks) out.push(`- @${a.who}:`, quote(a.body));
  }
  return fit(out.join("\n"), steps([
    onBranch(pr, d),
    "Go through the checklist in order. Make each change, or, where you disagree, say why instead of changing code.",
    `Run the tests that cover what you touched, then commit and push to \`${d?.head ?? "the PR branch"}\`.`,
    "Reply with the checklist, each item marked done or explained. Do not resolve threads or post on GitHub unless asked.",
  ]), `\`gh pr view ${pr.number} -R ${pr.repo} --comments\` shows every comment.`);
}

// path: one file's piece, or null for the whole diff.
export function diffPrompt(pr, path, diff) {
  const { text, cut } = clip(diff, PROMPT_MAX - 1200);
  return [`Review ${path ? `the change to \`${path}\`` : "this diff"} from pull request ${pr.repo}#${pr.number}: ${pr.title}`, pr.url, "",
    "```diff", text.replace(/\n$/, ""), "```",
    ...(cut ? [`(Cut at ${text.length} characters: \`gh pr diff ${pr.number} -R ${pr.repo}\` shows all of it.)`] : []), "",
    "Look for bugs, risky edits and missing tests. List findings by file and line, most serious first, with concrete fixes."].join("\n");
}

// The body, cut to leave room for the closing steps, which always stay whole.
function fit(body, tail, rest) {
  const end = tail.join("\n");
  const { text, cut } = clip(body, PROMPT_MAX - end.length - rest.length - 20);
  return `${text}${cut ? `\n\n(Cut to fit: ${rest})` : ""}\n${end}`;
}
