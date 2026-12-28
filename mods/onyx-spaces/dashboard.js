import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, home, layout, panes, run, setShared, settings, shared, spaces, theme, window } from "herdr";
import { inventory } from "./cleanup.js";
import { openCleanup, openWorktree } from "./menu.js";
import { dashboardRows, FILTERS, worktreePRs } from "./dashboard-data.js";
import { place, tilde } from "./worktrees.js";
import { pinGroups, pinKey, readPins, togglePin, watchRows } from "./watchlist.js";

const PAGE = "worktrees";
const WIDE = 904;
const SYNC_WIDTH = 116;
const MAX_READS = 3;
const source = (target) => ({ ...target, data: null, prs: new Map(), nextGit: 0, nextPR: 0, gitError: "", prError: "" });
const view = (node) => node?.id === "view" ? node : (node?.children ?? []).map(view).find(Boolean);
const shown = () => view(layout())?.active === PAGE;
const scope = () => {
  const s = spaces().find((s) => s.active);
  const folder = s && place(s, panes());
  return folder ? { id: s.id, folder, on: s.machine ?? undefined, key: JSON.stringify([s.id, s.machine, folder]) } : null;
};
const activate = (child) => run("layout.select", { stack: "view", child });
const noun = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const branch = (r) => r.branch ?? `Detached${r.head ? ` · ${r.head.slice(0, 7)}` : ""}`;
const baseName = (path) => path.split("/").filter(Boolean).pop() ?? path;
const icon = (name, color, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none().text_color(color);
const label = (text, color) => div().min_w(0).truncate().text_color(color).child(text);
const mono = (el) => el.font_family("JetBrains Mono");
const agentName = (a) => a.program?.name ?? a.app ?? a.tab_name ?? "Agent";
const agentTime = (since) => {
  if (since == null) return "";
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function button(t, id, text, action, { primary = false, selected = false, border = false, tone, tip, glyph } = {}) {
  const el = h_flex().id(id).h(28).px(8).gap(6).flex_none().items_center().rounded(6).text_size(12).cursor_pointer()
    .role("button").accessibility_label(tip ?? text).tooltip(tip ?? text).on_click(action)
    .text_color(tone ?? t.muted).hover((e) => e.bg(t.hover).text_color(t.foreground));
  if (selected || border || primary) el.border_1().border_color(t.border);
  if (selected) el.bg(t.selected).text_color(t.foreground);
  if (primary) el.bg(t.solid ?? t.foreground).text_color(t.solid_foreground ?? t.background)
    .hover((e) => e.opacity(0.87)).font_semibold();
  if (glyph) el.child(icon(glyph, primary ? t.solid_foreground ?? t.background : tone ?? t.muted));
  return el.child(text);
}

export class Dashboard {
  constructor(cx) {
    this.filter = this.watchFilter = "all";
    this.watching = false;
    this.pins = readPins(localStorage);
    this.watchSources = new Map();
    this.updateWatchSources();
    this.pending = 0;
    this.width = 0;
    this.open = null;
    this.actionError = "";
    cx.timer.every(400, (cx) => this.tick(cx));
    cx.timer.every(1000, (cx) => {
      if (shown() && agents().some((a) => a.status === "working")) cx.notify();
    });
  }

  updateWatchSources() {
    const next = pinGroups(this.pins);
    for (const [key, group] of next) {
      const prev = this.watchSources.get(key);
      const same = prev?.pins.size === group.pins.size && [...group.pins.keys()].every((path) => prev.pins.has(path));
      next.set(key, same ? prev : source(group));
    }
    this.watchSources = next;
  }

  pin(r, cx) {
    try {
      this.pins = togglePin(localStorage, this.pins, r);
      this.updateWatchSources();
      this.actionError = "";
      this.tick(cx);
    } catch (e) { this.actionError = `Couldn’t save Watchlist: ${e.message}`; }
    cx.notify();
  }

  setMode(watching, cx) {
    if (this.watching === watching) return;
    this.watching = watching;
    this.open = null;
    this.actionError = "";
    this.tick(cx);
    cx.notify();
  }

  tick(cx, refresh = false) {
    if (!shown()) { this.wasShown = false; return; }
    if (!this.watching) {
      const here = scope();
      if (this.repoSource?.key !== here?.key) {
        this.repoSource = here ? source(here) : null;
        this.open = null;
        this.actionError = "";
        cx.notify();
      }
    }
    const sources = this.watching ? [...this.watchSources.values()] : this.repoSource ? [this.repoSource] : [];
    if (refresh || !this.wasShown) for (const s of sources) {
      s.nextGit = 0;
      if (refresh) s.nextPR = 0;
    }
    this.wasShown = true;
    const now = Date.now(), foreground = window()?.active !== false;
    for (const s of sources) {
      if (this.pending >= MAX_READS) break;
      if (!s.gitJob && now >= s.nextGit && (foreground || s.nextGit === 0)) this.readGit(s, cx);
      if (this.pending >= MAX_READS) break;
      if (s.data && !s.gitError && !s.gitJob && !s.prJob && now >= s.nextPR && (foreground || s.nextPR === 0)) this.readPRs(s, cx);
    }
  }

  isCurrent(s) {
    return shown() && (this.watching ? this.watchSources.get(s.key) === s : this.repoSource === s && scope()?.key === s.key);
  }

  readGit(s, cx) {
    const job = s.gitJob = {};
    const current = () => s.gitJob === job && this.isCurrent(s);
    this.pending++;
    cx.spawn(async (cx) => {
      try {
        const data = await inventory(s.folder, s.on, { dashboard: true, current, watch: s.pins });
        if (!data || !current()) return;
        const signature = JSON.stringify(data.rows.map((r) => [r.path, r.branch, r.prunable]));
        if (signature !== s.data?.signature || s.data?.repo !== data.repo || s.gitError) {
          s.nextPR = 0;
          s.prs = new Map();
          s.prJob = null;
          s.prError = "";
        }
        s.data = { ...data, signature };
        s.gitError = "";
      } catch (e) {
        if (current()) s.gitError = /not a git repository/i.test(e.message) ? "The folder isn’t in a Git repository." : `Couldn’t read worktrees: ${e.message}`;
      } finally {
        this.pending--;
        if (s.gitJob === job) {
          s.nextGit = current() ? Date.now() + 8000 : 0;
          s.gitJob = null;
          if (this.isCurrent(s)) cx.notify();
        }
      }
    });
  }

  readPRs(s, cx) {
    const job = s.prJob = {};
    const current = () => s.prJob === job && !s.gitError && this.isCurrent(s);
    this.pending++;
    cx.spawn(async (cx) => {
      try {
        const rows = s.pins ? s.data.rows.filter((r) => !r.prunable && !r.error) : s.data.rows;
        const cwd = s.pins ? rows[0]?.path : s.folder;
        const prs = cwd ? await worktreePRs(rows, cwd, s.on, current) : new Map();
        if (current()) { s.prs = prs; s.prError = ""; }
      } catch (e) {
        if (current()) { s.prs = new Map(); s.prError = `GitHub unavailable: ${e.message}`; }
      } finally {
        this.pending--;
        if (s.prJob === job) {
          s.nextPR = current() ? Date.now() + 45000 : 0;
          s.prJob = null;
          if (this.isCurrent(s)) cx.notify();
        }
      }
    });
  }

  // Existing spaces may have a pane in this checkout even when their first pane is elsewhere.
  openSpace(r, on) {
    activate("main");
    if (r.pane) run("pane.focus", { pane: r.pane.pane });
    else if (r.space) run("space.select", { id: r.space.id });
    else run("space.new", { folder: r.path, machine: on ?? "" });
  }

  openChanges(r, on, cx) {
    if (this.opening) return;
    const show = (space) => {
      const views = shared("git-changes.view") ?? {}, entry = views[space.id];
      const tab = space.tabs.some((t) => t.id === entry?.tab) ? entry.tab : null;
      const live = new Set(spaces().map((s) => s.id));
      const kept = Object.fromEntries(Object.entries(views).filter(([id]) => live.has(id)));
      setShared("git-changes.view", { ...kept, [space.id]: { item: { area: "all" }, source: { root: r.path, on: on ?? null }, at: Date.now(), tab, opening: tab ? null : Date.now() } });
      activate("main");
      if (tab) { run("tab.rename", { id: tab, name: "Changes" }); run("tab.select", { id: tab }); }
      else run("tab.new", { space: space.id, name: "Changes", mod: "git-changes", props: { role: "diff", space: space.id } });
    };
    const space = r.paneSpace ?? r.space;
    if (space) { show(space); return; }
    this.opening = pinKey(r);
    this.actionError = "";
    run("space.new", { folder: r.path, machine: on ?? "" });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const s = spaces().find((s) => (s.machine ?? undefined) === on && s.folder === r.path);
          if (s) { show(s); return; }
          await cx.sleep(100);
        }
        this.actionError = "Couldn’t open a space for this checkout. Open the branch and try again.";
      } finally { this.opening = null; cx.notify(); }
    });
  }

  openPR(r, fix = false) {
    const s = r.paneSpace ?? r.space;
    const target = s && r.branch ? { id: s.id, cwd: r.path, on: s.machine ?? null, branch: r.branch } : null;
    setShared("onyx-prs.open-worktree", { at: Date.now(), pr: r.pr, target, fix });
    activate("prs");
  }

  cell(el, width) { return div().w(width).min_w(0).flex_none().child(el); }

  syncCell(t, r, key) {
    const sync = r.sync;
    const state = sync?.kind ?? (r.error && !r.prunable ? "unknown" : "none");
    const el = h_flex().id(`${key}-sync`).pl(8).gap(6).items_center().min_w(0);
    if (state === "tracking") {
      const { upstream, ahead, behind } = sync;
      el.tooltip(`${ahead} ahead, ${behind} behind ${upstream} · based on local refs`);
      if (ahead || behind) return mono(el)
        .when(ahead > 0, (e) => e.child(label(`↑${ahead}`, t.ansi2)))
        .when(behind > 0, (e) => e.child(label(`↓${behind}`, t.ansi3)));
      return el.child(label("In sync", t.dim));
    }
    if (state === "gone") return el.tooltip(`Upstream ${sync.upstream} is missing from local refs`)
      .child(label("Upstream gone", t.ansi3));
    if (state === "untracked") return el.tooltip("This branch has no upstream configured")
      .child(label("No upstream", t.dim));
    if (state === "detached") return el.tooltip("Detached HEAD has no branch to compare")
      .child(label("Detached HEAD", t.dim));
    if (state === "unknown") return el.tooltip(r.error).child(label("Sync unknown", t.ansi3));
    return el.child(label("—", t.dim));
  }

  tableHead(t) {
    const head = (text) => label(text, t.muted).text_size(11).font_semibold();
    return h_flex().h(32).flex_none().px(12).gap(8).items_center().border_b_1().border_color(t.border).bg(t.chrome)
      .child(head("Branch / checkout").flex_1())
      .child(this.cell(head("Sync"), SYNC_WIDTH))
      .child(this.cell(head("Agents"), 142)).child(this.cell(head("Changes"), 80))
      .child(this.cell(head("PR"), 60)).child(this.cell(head("Checks"), 82)).child(this.cell(head("Status"), 106))
      .child(this.cell(div(), 32));
  }

  row(t, r, wide) {
    const on = r.on ?? undefined;
    const attn = t.ansi3, name = branch(r);
    const a = r.agents[0], n = r.files?.length ?? 0, extra = r.agents.length - 1;
    const active = r.pane?.focused || r.space?.active;
    const key = pinKey(r), rowKey = `wt-${key}`, pinned = this.pins.has(key);
    const sourceLabel = this.watching ? `${baseName(r.repo)} · ${on ?? "Local"}` : tilde(r.path, on ? null : home());
    const pin = button(t, `${rowKey}-pin`, "", (_e, cx) => this.pin(r, cx), {
      tone: pinned ? t.foreground : t.dim,
      selected: pinned && !this.watching,
      glyph: pinned && this.watching ? "pin-off" : "pin",
      tip: `${pinned ? "Unpin" : "Pin"} ${name} ${pinned ? "from" : "to"} Watchlist`,
    }).w(32).justify_center();
    const checkout = v_flex().min_w(0).gap(3).when(wide, (e) => e.flex_1())
      .child(h_flex().min_w(0).gap(6).items_center().child(icon("branch", active ? t.accent : t.dim, 13))
        .child(mono(label(name, t.foreground)).text_size(12.5).font_semibold()))
      .child(label(sourceLabel, t.dim).pl(19).text_size(11));
    if (!r.prunable && !r.loading && !r.unavailable) checkout.id(`${rowKey}-open`).cursor_pointer().role("button").accessibility_label(`Open ${name}`)
      .tooltip(this.watching ? `${r.repo}\n${r.path}${on ? ` · ${on}` : ""}` : r.path)
      .hover((e) => e.text_color(t.foreground)).on_click(() => this.openSpace(r, on));
    const agent = a ? button(t, `${rowKey}-agent`, `${agentName(a)}${a.status === "working" && a.since != null ? ` · ${agentTime(a.since)}` : ""}${extra > 0 ? ` +${extra}` : ""}`,
      () => { activate("main"); run("agent.focus", { terminal: a.address }); }, {
        tone: a.status === "blocked" ? attn : a.status === "working" ? t.working : t.muted,
        tip: `Focus ${agentName(a)} · ${r.agents.map((x) => `${agentName(x)} (${x.status})`).join(", ")}`,
      }) : label("—", t.dim).pl(8);
    const changes = r.error ? label("Unknown", attn).pl(8).id(`${rowKey}-error`).tooltip(r.error)
      : n ? button(t, `${rowKey}-diff`, this.opening === key ? "Opening…" : noun(n, "file"), (_e, cx) => this.openChanges(r, on, cx), { tip: `View changes in ${name}` })
      : label(r.files ? "Clean" : "—", t.dim).pl(8);
    const pr = r.pr ? button(t, `${rowKey}-pr`, `#${r.pr.number}`, () => this.openPR(r), { tip: `${r.pr.repo} #${r.pr.number} · ${r.pr.title}` }) : label("—", t.dim).pl(8);
    const [checksText, checkTone] = { pass: ["Passed", t.done], fail: ["Failed", t.ansi1], pending: ["Running", attn] }[r.pr?.checks] ?? ["—", t.dim];
    const canFix = !r.unavailable && r.pr?.checks === "fail" && r.pr.state === "OPEN" && r.head === r.pr.head && Boolean(r.branch && (r.paneSpace ?? r.space));
    const checks = r.pr?.checks === "fail" ? button(t, `${rowKey}-ci`, canFix ? "Fix CI" : checksText, () => this.openPR(r, canFix),
      { tone: checkTone, tip: canFix ? `Fix failing checks for #${r.pr.number} with an agent in ${name}` : `Open failing checks for #${r.pr.number}` })
      : r.prError ? label("CI unknown", attn).pl(8).id(`${rowKey}-github`).tooltip(r.prError) : label(checksText, checkTone).pl(8);
    const [status, tone] = r.loading ? ["Loading…", t.dim] : r.prunable ? ["Folder missing", attn] : r.unavailable ? ["Unavailable", attn]
      : a?.status === "blocked" ? ["Needs you", attn] : r.working ? ["Working", t.working]
      : r.pr?.state === "MERGED" || r.reason === "merged" ? ["Merged", t.done] : r.reason === "gone" ? ["Finished", t.muted]
      : r.locked ? ["Locked", attn] : a?.status === "done" ? ["Agent done", t.done] : [r.main ? "Main" : "Idle", t.dim];
    const statusLabel = h_flex().gap(5).items_center().px(8).child(div().size(5).flex_none().rounded_full().bg(tone)).child(label(status, tone));
    const detailsOpen = this.open === key;
    const strip = h_flex().min_w(0).gap(8).items_center();
    if (wide) strip.child(checkout).child(this.cell(this.syncCell(t, r, rowKey), SYNC_WIDTH))
      .child(this.cell(agent, 142)).child(this.cell(changes, 80))
      .child(this.cell(pr, 60)).child(this.cell(checks, 82)).child(this.cell(statusLabel, 106)).child(pin);
    else strip.flex_wrap().when(Boolean(r.sync || (r.error && !r.prunable)), (el) => el.child(this.syncCell(t, r, rowKey)))
      .child(agent).child(changes).when(Boolean(r.pr), (el) => el.child(pr))
      .when(Boolean(r.pr || r.prError), (el) => el.child(checks)).child(statusLabel);
    return v_flex().min_w(0).px(12).py(8).gap(5).flex_none().border_b_1().border_color(t.border)
      .when(active, (el) => el.bg(t.selected)).when(!wide, (el) => el.child(h_flex().min_w(0).gap(8).items_center().child(checkout.flex_1()).child(pin)))
      .child(strip)
      .when(r.overlap.length > 0, (el) => el.child(h_flex().pl(11)
        .child(button(t, `${rowKey}-overlap`, `${detailsOpen ? "Hide" : "Show"} ${noun(r.overlap.length, "overlapping file")}`, (_e, cx) => {
          this.open = detailsOpen ? null : key; cx.notify();
        }, { tone: attn, glyph: detailsOpen ? "chevron-down" : "chevron-right" }))))
      .when(detailsOpen && r.overlap.length > 0, (el) => el.child(v_flex().ml(19).pb(4).gap(4)
        .child(label("Uncommitted in more than one checkout; not necessarily a merge conflict.", t.muted).text_size(11))
        .children(r.overlap.map(({ file, others }, i) => h_flex().id(`${rowKey}-file-${i}`).min_w(0).gap(8).items_center()
          .tooltip(`${file}\nAlso in: ${others.map(branch).join(", ")}`)
          .child(mono(label(file, t.foreground)).flex_1().text_size(11.5))
          .child(label(others.map(branch).join(", "), t.dim).max_w("45%").text_size(11))))));
  }

  render() {
    const t = theme(), here = this.watching ? null : scope();
    const s = here?.key === this.repoSource?.key ? this.repoSource : null;
    const data = s?.data;
    const rows = this.watching ? watchRows(this.watchSources, spaces(), panes(), agents()) : data
      ? dashboardRows(data.rows, spaces(), panes(), agents(), here.on, s.prs).map((r) => ({ ...r, on: here.on, repo: data.repo })) : [];
    const zoom = settings().zoom || 1;
    const wide = this.width >= WIDE * zoom;
    const matches = (r, id) => id === "all" || (id === "overlap" ? r.overlap.length > 0 : r[id]);
    const filter = this.watching ? this.watchFilter : this.filter;
    const visible = rows.filter((r) => matches(r, filter));
    const meta = this.watching
      ? `${this.pins.size} pinned · ${this.watchSources.size} ${this.watchSources.size === 1 ? "repository" : "repositories"}`
      : data ? `${noun(rows.length, "checkout")}${data.base ? ` · Base ${data.base}` : ""}${here.on ? ` · ${here.on}` : ""}` : "Branch, changes, and agent status";
    return v_flex().id("worktree-dashboard").size_full().min_w(0).min_h(0).rounded(8).overflow_hidden().bg(t.background).text_size(12)
      .on_size_change(({ width }, cx) => {
        const wasWide = this.width >= WIDE * zoom;
        this.width = width;
        if ((width >= WIDE * zoom) !== wasWide) cx.notify();
      })
      .child(v_flex().px(16).pt(14).pb(12).gap(12).flex_none().border_b_1().border_color(t.border)
        .child(h_flex().gap(12).flex_wrap().items_center()
          .child(v_flex().flex_1().min_w(170).gap(4)
            .child(h_flex().gap(8).items_center().child(icon("git-branch", t.dim, 17))
              .child(label(this.watching ? "Worktree Watchlist" : "Worktrees", t.foreground).text_size(17).font_semibold())
              .when(Boolean(data), (el) => el.child(label(baseName(data.repo), t.muted).text_size(12))))
            .child(label(meta, t.dim).text_size(11.5)))
          .child(h_flex().gap(6).flex_wrap().items_center()
            .child(button(t, "worktrees-back", "Back to tabs", () => activate("main")))
            .when(this.watching ? this.pins.size > 0 : Boolean(here), (el) => el.child(button(t, "worktrees-refresh", "Refresh",
              (_e, cx) => this.tick(cx, true), { border: true })))
            .when(Boolean(data), (el) => el.child(button(t, "worktrees-cleanup", "Clean up", () => openCleanup(here.id), { border: true }))
              .child(button(t, "worktrees-new", "New worktree", () => openWorktree(here.id, "new"), { primary: true, glyph: "plus" })))))
        .child(h_flex().gap(6).flex_wrap()
          .child(button(t, "worktrees-current", "Current repo", (_e, cx) => this.setMode(false, cx), { selected: !this.watching }))
          .child(button(t, "worktrees-watchlist", `Watchlist · ${this.pins.size}`, (_e, cx) => this.setMode(true, cx),
            { selected: this.watching, glyph: "pin" })))
        .when(Boolean(data || (this.watching && rows.length)), (el) => el.child(h_flex().gap(6).flex_wrap()
          .children(FILTERS.filter(([id]) => !this.watching || id !== "overlap").map(([id, text]) =>
            button(t, `worktrees-filter-${id}`, `${text} · ${rows.filter((r) => matches(r, id)).length}`, (_e, cx) => {
              if (this.watching) this.watchFilter = id;
              else this.filter = id;
              this.open = null;
              cx.notify();
            }, { selected: filter === id }))))))
      .children([s?.gitError, s?.prError, this.actionError].filter(Boolean).map((text) =>
        div().flex_none().px(16).py(8).text_color(t.ansi3).border_b_1().border_color(t.border).child(text)))
      .when(wide && visible.length > 0, (el) => el.child(this.tableHead(t)))
      .child(v_flex().id("worktree-dashboard-rows").flex_1().min_h(0).overflow_y_scrollbar()
        .children(visible.map((r) => this.row(t, r, wide)))
        .when(!visible.length, (el) => el.child(div().px(16).py(18).text_color(t.dim).child(
          this.watching && !rows.length ? "Pin a checkout from Current repo to follow it here."
            : rows.length ? "No worktrees match this filter. Choose All to see every checkout."
            : !here ? "Open a Git repository in Spaces to list its worktrees."
            : !data ? s?.gitError ? "Choose another space, or refresh to try again." : "Reading worktrees…"
            : "No working checkouts in this repository."))));
  }
}
