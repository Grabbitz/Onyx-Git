// Clean up worktrees (the space menu's dialog): the repo's linked worktrees, each with what makes it
// finished (folder missing, merged into the default branch, upstream gone); finished clean ones start
// ticked. Remove closes the spaces showing them and runs `git worktree remove` on each ticked one only
// (--force only for ones with uncommitted changes you ticked yourself; a missing folder just loses its
// records). Unticked worktrees are never touched, so no repo-wide `git worktree prune`. Fetch runs `git fetch --prune`
// so branches deleted on the remote show as gone.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, spaces, panes, terminals, exec, home, run } from "herdr";
import { place, inside, parseWorktrees, goneBranches, classify, tilde } from "./worktrees.js";

const MONO = "JetBrains Mono";
const git = (args, cwd, on, timeout) => exec("git", args, { cwd, on, ...(timeout ? { timeout } : {}) })
  .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
const why = (r) => String(r.stderr ?? "").trim().split("\n").pop() || `git exit ${r.code}`;
const lines = (r) => (r?.code === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : []);

export class Cleanup {
  constructor(cx) {
    const s = spaces().find((x) => x.id === props()?.space);
    this.on = s?.machine ?? undefined;
    this.folder = s ? place(s, panes()) : null;
    this.userHome = this.on ? null : home();
    this.rows = undefined; // undefined while reading
    this.picked = new Set();
    this.busy = ""; // "" | "fetch" | "remove"
    this.error = "";
    this.note = "";
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.reload(cx);
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try { await this.read(); } catch (e) { this.error = String(e?.message ?? e); this.rows ??= []; }
      cx.notify();
    });
  }

  async read() {
    if (!this.folder) throw new Error("This space has no folder.");
    const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], this.folder, this.on);
    if (common.code !== 0) throw new Error("This space isn't in a git repository.");
    this.repo = common.stdout.trim().replace(/\/\.git$/, "");
    const [list, head, track] = await Promise.all([
      git(["worktree", "list", "--porcelain"], this.repo, this.on),
      git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], this.repo, this.on),
      git(["for-each-ref", "--format=%(refname:short)%09%(upstream:track)", "refs/heads"], this.repo, this.on),
    ]);
    if (list.code !== 0) throw new Error(why(list));
    const trees = parseWorktrees(list.stdout);
    this.base = head.code === 0 ? head.stdout.trim() : await this.firstRef(["origin/main", "origin/master", "main", "master"]);
    const live = trees.filter((w) => !w.main && !w.bare && !w.prunable);
    const [merged, heads, dirty, baseHead, fresh] = await Promise.all([
      this.base ? git(["branch", "--format=%(refname:short)", "--merged", this.base], this.repo, this.on) : null,
      Promise.all(live.filter((w) => !w.branch && w.head && this.base).map(async (w) =>
        (await git(["merge-base", "--is-ancestor", w.head, this.base], this.repo, this.on)).code === 0 ? w.path : null)),
      Promise.all(live.map(async (w) => {
        const r = await git(["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], w.path, this.on);
        return [w.path, r.code === 0 ? r.stdout.trim() !== "" : null];
      })),
      this.base ? git(["rev-parse", this.base], this.repo, this.on) : null,
      // Branches never committed to: their reflog holds only "branch: Created from …".
      Promise.all(live.filter((w) => w.branch).map(async (w) => {
        const r = await git(["reflog", "show", "-n", "2", "--format=%H", `refs/heads/${w.branch}`], this.repo, this.on);
        return r.code === 0 && lines(r).length === 1 ? w.branch : null;
      })),
    ]);
    const baseBranch = this.base?.replace(/^origin\//, "");
    const ps = panes(), places = spaces().filter((s) => (s.machine ?? undefined) === this.on).map((s) => place(s, ps));
    this.rows = classify(trees, {
      merged: new Set(lines(merged).filter((b) => b !== baseBranch)),
      gone: goneBranches(track.stdout),
      mergedHeads: new Set(heads.filter(Boolean)),
      dirty: new Map(dirty),
      fresh: new Set(fresh.filter(Boolean)),
      baseHead: baseHead?.code === 0 ? baseHead.stdout.trim() : null,
      open: new Set(trees.filter((w) => places.some((p) => inside(p, w.path))).map((w) => w.path)),
    });
    this.picked = new Set(this.rows.filter((r) => r.preselect).map((r) => r.path));
  }

  async firstRef(refs) {
    for (const ref of refs) if ((await git(["rev-parse", "--verify", "--quiet", ref], this.repo, this.on)).code === 0) return ref;
    return null;
  }

  fetch(cx) {
    if (this.busy || !this.repo) return;
    this.busy = "fetch"; this.error = ""; this.note = "";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await git(["fetch", "--prune", "--quiet"], this.repo, this.on, 120000);
      if (r.code !== 0) this.error = why(r);
      try { await this.read(); } catch (e) { this.error = String(e?.message ?? e); }
      this.busy = "";
      cx.notify();
    });
  }

  remove(cx) {
    const chosen = (this.rows ?? []).filter((r) => this.picked.has(r.path) && r.selectable);
    if (this.busy || !chosen.length) return;
    this.busy = "remove"; this.error = ""; this.note = "";
    cx.notify();
    cx.spawn(async (cx) => {
      // The spaces showing them go first; wait for their programs to stop writing.
      const ps = panes(), terms = new Set();
      for (const s of spaces()) {
        if ((s.machine ?? undefined) !== this.on || !chosen.some((r) => inside(place(s, ps), r.path))) continue;
        const tabs = new Set(s.tabs.map((c) => c.id));
        for (const p of ps) if (p.terminal && tabs.has(p.tab)) terms.add(p.terminal);
        run("space.close", { id: s.id, confirmed: true });
      }
      const deadline = Date.now() + 10000;
      while (terms.size && terminals().some((k) => k.state === "live" && terms.has(k.address))) {
        if (Date.now() > deadline) { this.error = "Their terminals haven't stopped yet. Remove again in a moment."; this.busy = ""; return cx.notify(); }
        await cx.sleep(50);
      }
      const failed = [];
      for (const r of chosen) {
        const res = await git(["worktree", "remove", ...(r.dirty ? ["--force"] : []), r.path], this.repo, this.on, 600000);
        if (res.code !== 0) failed.push(`${r.branch ?? tilde(r.path, this.userHome)}: ${why(res)}`);
      }
      const done = chosen.length - failed.length;
      this.note = done ? `Removed ${done} worktree${done === 1 ? "" : "s"}.` : "";
      this.error = failed.join("\n");
      try { await this.read(); } catch (e) { this.error ||= String(e?.message ?? e); }
      this.busy = "";
      cx.notify();
    });
  }

  toggle(r, cx) {
    if (!r.selectable || this.busy) return;
    if (this.picked.has(r.path)) this.picked.delete(r.path); else this.picked.add(r.path);
    cx.notify();
  }

  render() {
    const t = theme();
    const rows = this.rows ?? [];
    const ps = panes(), sp = spaces();
    const chosen = rows.filter((r) => this.picked.has(r.path) && r.selectable);
    const risky = chosen.filter((r) => r.dirty).length;
    const closing = sp.filter((s) => (s.machine ?? undefined) === this.on && chosen.some((r) => inside(place(s, ps), r.path))).length;
    const chip = (text, color) => div().h(20).px(7).flex_none().flex().items_center().rounded(5).border_1().border_color(t.border)
      .text_size(11).text_color(color).child(text);
    const button = (id, label, act, primary, off) => h_flex().id(id).h(28).px(12).flex_none().items_center().rounded(7)
      .when(primary, (el) => el.bg(t.solid ?? t.foreground).text_color(t.solid_foreground ?? t.background).font_semibold())
      .when(!primary, (el) => el.border_1().border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .text_size(12.5).when(off, (el) => el.opacity(0.45)).when(!off, (el) => el.cursor_pointer().on_click(act)).child(label);
    const row = (r) => {
      const on = this.picked.has(r.path);
      const open = sp.some((s) => (s.machine ?? undefined) === this.on && inside(place(s, ps), r.path));
      const reason = { missing: ["folder missing", t.dim], merged: [`merged into ${this.base}`, t.done], gone: ["deleted upstream", t.done] }[r.reason]
        ?? ["in progress", t.dim];
      return h_flex().id(`wt-${r.path}`).h(46).flex_none().px(10).gap(10).items_center().rounded(7)
        .when(r.selectable, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggle(r, cx)))
        .when(on, (el) => el.bg(t.selected))
        .child(div().size(16).flex_none().rounded(4).border_1().flex().items_center().justify_center().text_size(11).font_bold()
          .border_color(on ? (t.solid ?? t.foreground) : t.input ?? t.border).bg(on ? (t.solid ?? t.foreground) : t.background)
          .text_color(t.solid_foreground ?? t.background).when(!r.selectable, (el) => el.opacity(0.4)).child(on ? "✓" : ""))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().min_w(0).truncate().font_family(MONO).text_size(12.5).text_color(t.foreground)
            .child(r.branch ?? `detached ${r.head?.slice(0, 7) ?? ""}`))
          .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(tilde(r.path, this.userHome))))
        .when(open, (el) => el.child(chip(on ? "space closes" : "open in a space", t.muted)))
        .when(r.dirty, (el) => el.child(chip("uncommitted changes", t.blocked ?? t.ansi3)))
        .when(Boolean(r.locked), (el) => el.child(chip("locked", t.dim)))
        .child(chip(reason[0], reason[1]));
    };
    return v_flex().id("wt-cleanup").track_focus(this.handle).size_full().p(16).gap(10).bg(t.popover).text_size(13).text_color(t.foreground)
      .on_key_down((e) => { if (e.key === "escape") closeOverlay(props().overlay); })
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(14).font_semibold().child("Clean up worktrees"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.repo ? tilde(this.repo, this.userHome) : ""))
        .child(button("wt-fetch", this.busy === "fetch" ? "Fetching…" : "Fetch", (_e, cx) => this.fetch(cx), false, Boolean(this.busy) || !this.repo)
          .tooltip("git fetch --prune: branches deleted on the remote show as finished")))
      .child(div().text_size(12).text_color(t.muted)
        .child("Finished worktrees are ticked: folder missing, branch deleted upstream, or merged and not open. Uncommitted work is never ticked for you."))
      .child(v_flex().id("wt-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .when(this.rows === undefined, (el) => el.child(div().py(8).text_size(12.5).text_color(t.dim).child("Reading worktrees…")))
        .when(this.rows !== undefined && !rows.length && !this.error, (el) => el.child(div().py(8).text_size(12.5).text_color(t.dim)
          .child("No other worktrees. New worktree space in this menu makes one.")))
        .children(rows.map(row)))
      .when(risky > 0, (el) => el.child(div().text_size(12).text_color(t.ansi1)
        .child(`${risky} ticked worktree${risky === 1 ? " has" : "s have"} uncommitted changes: removing discards them.`)))
      .when(closing > 0, (el) => el.child(div().text_size(12).text_color(t.blocked ?? t.ansi3)
        .child(`Removing closes ${closing} space${closing === 1 ? "" : "s"} and ends ${closing === 1 ? "its" : "their"} terminals.`)))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(this.error)))
      .when(Boolean(this.note) && !this.error, (el) => el.child(div().text_size(12).text_color(t.muted).child(this.note)))
      .child(h_flex().gap(8).items_center().justify_end()
        .child(button("wt-cancel", "Close", () => closeOverlay(props().overlay), false, false))
        .child(button("wt-remove", this.busy === "remove" ? "Removing…" : `Remove ${chosen.length || ""}`.trim(),
          (_e, cx) => this.remove(cx), true, Boolean(this.busy) || !chosen.length)));
  }
}
