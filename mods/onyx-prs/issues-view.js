import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, TextView } from "gpui-base";
import { closeOverlay, focused, knownAgents, openOverlay, run, shared, spaces, theme } from "herdr";
import { issueSource, listIssues, planIssue, quotaLeft, startIssue, verifyTree, reviewIssue, publishIssue } from "./issues.js";
import { BINDINGS } from "./accounts.js";

const text = (value, color, size = 13) => div().text_size(size).text_color(color).child(value);
const button = (t, id, label, action, { primary = false, disabled = false } = {}) => h_flex().id(id).h(28).px(10).flex_none().items_center()
  .rounded(5).text_size(12).border_1().border_color(primary ? t.solid ?? t.foreground : t.border)
  .bg(primary ? t.solid ?? t.foreground : t.chrome).text_color(primary ? t.solid_foreground ?? t.background : t.foreground)
  .when(disabled, el => el.opacity(0.45)).when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action))
  .role("button").accessibility_label(label).child(label);

export function issueLauncher() {
  const t = theme();
  return h_flex().id("issue-launcher").size_full().px(10).gap(6).items_center().border_b_1().border_color(t.border).bg(t.chrome)
    .child(text("Issue worktrees", t.muted, 12).flex_1().min_w(0).truncate())
    .child(button(t, "issue-start", "Start from issue…", () => {
      const f = focused(), s = spaces().find(s => s.id === f?.space) ?? spaces().find(s => s.active);
      openOverlay({ mod: "onyx-prs", kind: "dialog", modal: true, width: 720, height: 0.86,
        props: { issueFlow: { cwd: f?.cwd || s?.folder || null, on: s?.machine ?? null, here: s?.branch ?? null } } });
    }));
}

function openTree(job, agent = null, prompt = null) {
  const existing = spaces().find(s => (s.machine ?? null) === job.on && s.folder.replace(/\/$/, "") === job.path);
  const args = { folder: job.path, ...(agent ? { name: `Issue #${job.issue.number}`, argv: agent.run, task: prompt } : {}) };
  if (existing) {
    if (agent) run("tab.new", { ...args, space: existing.id });
    else run("space.select", { id: existing.id });
  } else {
    const { name: tab, ...rest } = args;
    run("space.new", { ...rest, ...(tab ? { tab } : {}), machine: job.on ?? "" });
  }
  run("layout.select", { stack: "view", child: "main" });
}

export class IssueFlow {
  constructor(ctx, overlay, cx) {
    this.ctx = ctx; this.overlay = overlay; this.busy = ""; this.error = "";
    this.issues = []; this.job = null; this.agents = []; this.agent = null; this.query = "";
    this.review = null; this.confirm = false;
    this.input = InputState.new({ placeholder: "Filter open issues or enter #123" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value().trim(); cx.notify(); });
    this.load(cx);
  }

  action(label, cx, work) {
    if (this.busy) return;
    this.busy = label; this.error = ""; cx.notify();
    cx.spawn(async cx => {
      try { await work(); }
      catch (e) { this.error = e.message; }
      finally { this.busy = ""; if (!this.closed) cx.notify(); }
    });
  }

  load(cx) {
    this.action("Reading repository…", cx, async () => {
      this.source = await issueSource(this.ctx);
      this.issues = await listIssues(this.source);
    });
  }

  pick(number, cx) {
    if (!this.source || this.busy) return;
    this.job = null; this.review = null; this.confirm = false;
    this.action(`Reading #${number}…`, cx, async () => {
      const [job, discovery] = await Promise.all([planIssue(this.source, number),
        knownAgents({ on: this.source.on }).then(list => ({ list }), e => ({ error: e.message }))]);
      this.job = job;
      this.agents = (discovery.list ?? []).filter(a => a.installed && a.run?.length);
      this.agent = this.agents[0] ?? null;
      this.agentError = discovery.error;
    });
  }

  start(cx) {
    const job = this.job, agent = this.agent;
    if (!job || (!job.existing && !agent)) return;
    this.action(job.existing ? "Opening worktree…" : "Creating worktree…", cx, async () => {
      const result = job.existing ? { path: (await verifyTree(job)).cwd } : await startIssue(job);
      this.job = { ...job, path: result.path, existing: true };
      if (this.closed) return;
      openTree(this.job, result.prompt ? agent : null, result.prompt);
      closeOverlay(this.overlay);
    });
  }

  reviewDiff(cx) {
    this.action("Reading committed diff…", cx, async () => { this.review = await reviewIssue(this.job); });
  }

  publish(cx) {
    if (!this.confirm || !this.review || this.url) return;
    this.confirm = false;
    this.action("Pushing branch and creating PR…", cx, async () => {
      const binding = JSON.parse(localStorage.getItem(BINDINGS) ?? "{}")?.[this.job.repo.toLowerCase()];
      this.url = await publishIssue(this.job, this.review, binding);
    });
  }

  back(cx) {
    if (this.review) { this.review = null; this.confirm = false; }
    else this.job = null;
    this.error = ""; cx.notify();
  }

  render() {
    const t = theme(), job = this.job, review = this.review, off = Boolean(this.busy), query = this.query.toLowerCase();
    const number = Number(/^#?([1-9]\d*)$/.exec(query)?.[1]);
    const here = Number(/^(?:feat|fix)\/([1-9]\d*)-/.exec(this.ctx.here ?? "")?.[1]);
    const exact = Number.isSafeInteger(number) ? number : !query && Number.isSafeInteger(here) ? here : null;
    const matches = this.issues.filter(i => !query || (Number.isSafeInteger(number) ? i.number === number : i.title.toLowerCase().includes(query)));
    const list = v_flex().gap(6)
      .child(h_flex().id("issue-filter").h(34).px(9).rounded(6).border_1().border_color(t.border).bg(t.input ?? t.background)
        .child(Input.new(this.input).size_full().text_size(13).text_color(t.foreground)))
      .when(Boolean(exact && this.source), e => e.child(button(t, "issue-number", `Open issue #${exact}`, (_e, cx) => this.pick(exact, cx), { disabled: off })))
      .children(matches.filter(i => i.number !== exact).map(i => h_flex().id(`issue-${i.number}`).h(30).px(8).gap(9).items_center().rounded(5)
        .when(!off, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.pick(i.number, cx)))
        .child(text(`#${i.number}`, t.muted, 12).flex_none()).child(text(i.title, t.foreground).min_w(0).truncate())))
      .when(!off && !this.error && !matches.length && !exact, e => e.child(text(query ? "No matching titles. Enter an issue number to look it up." : "No open issues.", t.muted)));
    const md = (id, value) => TextView.markdown(id, value).raw_html(false).selectable(true).text_size(13).text_color(t.foreground);
    const body = !job ? list : v_flex().gap(10)
      .child(text(`#${job.issue.number}  ${job.issue.title}`, t.foreground, 17).font_semibold())
      .child(text(`${job.base} ← ${job.branch}`, t.muted, 12))
      .child(text(job.path, t.muted, 11))
      .when(Boolean(review), e => e.child(text(`Committed diff · ${review?.head.slice(0, 12)} · ${review?.patch.split("\n").length} lines`, t.foreground, 12))
        .child(md("issue-review-diff", review.patch.replace(/^/gm, "    "))))
      .when(!review, e => e.child(md(`issue-body-${job.issue.number}`, job.issue.body || "No description."))
        .child(text(`${job.issue.comments.totalCount} comment${job.issue.comments.totalCount === 1 ? "" : "s"}`, t.muted, 12))
        .children(job.issue.comments.nodes.map((c, i) => v_flex().gap(4).p(8).rounded(6).border_1().border_color(t.border)
          .child(text(c.author?.login ?? "ghost", t.muted, 12)).child(md(`issue-comment-${i}`, c.body)))));
    const snapshot = !job?.on ? shared("onyx-quota.alerts") : null;
    return v_flex().id("issue-flow").size_full().p(16).gap(10).bg(t.popover)
      .child(h_flex().items_center().gap(8).child(text(review ? "Review issue work" : "Start from issue", t.foreground, 16).font_semibold())
        .child(text(this.source?.remote ?? "", t.muted, 12).flex_1().min_w(0).truncate())
        .when(Boolean(job), e => e.child(button(t, "issue-github", "Open on GitHub", (_e, cx) => cx.open_url(job.issue.url)))))
      .child(v_flex().id("issue-scroll").flex_1().min_h(0).overflow_y_scrollbar().child(body))
      .when(Boolean(job && !job.existing), e => e.child(text("Agent", t.muted, 12))
        .child(h_flex().gap(6).flex_wrap().children(this.agents.map(a => {
          const left = quotaLeft(snapshot, a.key);
          return button(t, `issue-agent-${a.key}`, `${a.name} · ${left == null ? "quota unknown" : `${left}% left`}`,
            (_e, cx) => { this.agent = a; cx.notify(); }, { primary: a === this.agent, disabled: off });
        })))
        .when(!this.agents.length, row => row.child(text(this.agentError ? `Can’t read installed agents: ${this.agentError}` : "No agent installed on this machine.", t.muted))))
      .when(off || Boolean(this.error), e => e.child(text(this.busy || this.error, off ? t.muted : t.ansi1, 12)))
      .when(this.confirm, e => e.child(text(`Push ${job.branch} to ${job.remote} and create a PR as ${job.login} with “Closes #${job.issue.number}”?`, t.blocked, 12)))
      .child(h_flex().justify_end().items_center().gap(6).flex_wrap()
        .child(button(t, "issue-close", "Close", () => closeOverlay(this.overlay), { disabled: off }))
        .when(Boolean(job && !this.url), e => e.child(button(t, "issue-back", this.confirm ? "Cancel publish" : "Back", (_e, cx) => {
          if (this.confirm) { this.confirm = false; cx.notify(); } else this.back(cx);
        }, { disabled: off })))
        .when(Boolean(this.error && !job && !off), e => e.child(button(t, "issue-retry", "Reload issues", (_e, cx) => this.load(cx))))
        .when(Boolean(job && !review), e => e
          .when(job.existing, e => e.child(button(t, "issue-review", "Review committed diff", (_e, cx) => this.reviewDiff(cx), { disabled: off })))
          .child(button(t, "issue-run", job.existing ? "Open worktree" : "Create worktree & start", (_e, cx) => this.start(cx),
            { primary: true, disabled: off || (!job.existing && !this.agent) })))
        .when(Boolean(review && !this.url), e => e.child(button(t, "issue-publish", this.confirm ? "Push & create PR" : "Create PR…", (_e, cx) => {
          if (this.confirm) this.publish(cx); else { this.confirm = true; cx.notify(); }
        }, { primary: true, disabled: off })))
        .when(Boolean(this.url), e => e.child(button(t, "issue-open-pr", "Open pull request", (_e, cx) => cx.open_url(this.url), { primary: true }))));
  }
}
