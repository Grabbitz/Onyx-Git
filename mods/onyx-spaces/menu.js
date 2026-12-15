// The space's right-click menu, drawn like Herdr's own (same items) plus worktree upkeep:
// New worktree space / Open worktree / Remove this worktree open Herdr's worktree dialog;
// Clean up worktrees… opens onyx-spaces' own dialog (./cleanup.js). ↑/↓ move, Enter runs, Esc closes.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, spaces, panes, exec } from "herdr";
import { place } from "./worktrees.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;

// Herdr's worktree dialog (the shipped `worktree` mod): action "new" | "open" | "remove".
export function openWorktree(space, action) {
  openOverlay({ mod: "worktree", kind: "dialog", ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
    props: { space, action } });
}

export function openCleanup(space) {
  openOverlay({ mod: "onyx-spaces", kind: "dialog", width: 560, height: 480, props: { view: "cleanup", space } });
}

// A folder's checkout: "main" (a repo's own), "linked" (a worktree), or null outside git.
async function checkout(folder, on) {
  const [top, common] = await Promise.all([
    exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on }),
    exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on }),
  ]);
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

export class SpaceMenu {
  constructor(cx) {
    this.at = 0;
    this.git = null;
    this.id = props()?.space;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const s = spaces().find((x) => x.id === this.id);
    const folder = s && place(s, panes());
    if (folder) cx.spawn(async (cx) => { this.git = await checkout(folder, s.machine).catch(() => null); cx.notify(); });
  }

  items() {
    const id = this.id;
    return [
      ["Rename", "square-pen", () => run("space.rename", { id })],
      ...(this.git ? [
        ["New worktree space", "git-branch", () => openWorktree(id, "new")],
        ["Open worktree", "folder", () => openWorktree(id, "open")],
      ] : []),
      ...(this.git === "linked" ? [["Remove this worktree", "minus", () => openWorktree(id, "remove")]] : []),
      ...(this.git ? [["Clean up worktrees…", "archive", () => openCleanup(id)]] : []),
      ["Close", "x", () => run("space.close", { id }), true],
    ];
  }

  choose(i) {
    const it = this.items()[i];
    if (!it) return;
    closeOverlay(props()?.overlay);
    it[2]();
  }

  render() {
    const t = theme();
    const list = this.items();
    return v_flex().id("space-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(list.map(([label, icon, , split], i) => v_flex()
        .when(i > 0 && Boolean(split), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`smi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click(() => this.choose(i))
          .child(svg(ICON(icon)).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(label)))));
  }
}
