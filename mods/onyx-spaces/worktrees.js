// Git worktree facts for the Spaces menu and its Clean up worktrees dialog.
// Pure (no Herdr imports): tests/onyx-spaces.test.mjs loads it as text.

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

export const inside = (path, dir) => Boolean(path) && (path === dir || path.startsWith(`${dir}/`));

// `git worktree list --porcelain` -> [{ path, head, branch, main, bare, detached, locked, prunable }]; the main checkout first.
export function parseWorktrees(text = "") {
  const out = [];
  // With -z even a newline in a directory name is literal.
  text ??= "";
  const nul = text.includes("\0");
  for (const block of text.split(nul ? /\0\0+/ : /\n\n+/)) {
    const lines = block.split(nul ? "\0" : "\n").filter(Boolean);
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path) continue;
    const field = (name) => lines.find((l) => l === name || l.startsWith(`${name} `));
    out.push({
      path,
      head: field("HEAD")?.slice(5) ?? null,
      branch: field("branch")?.slice(7).replace(/^refs\/heads\//, "") ?? null,
      main: out.length === 0,
      bare: Boolean(field("bare")),
      detached: Boolean(field("detached")),
      locked: field("locked") != null ? field("locked").slice(7) || "locked" : null,
      prunable: field("prunable") != null,
    });
  }
  return out;
}

// `git status --porcelain=v2 -z --branch --no-renames`. With -z the path is
// literal, including whitespace; stop at the last metadata separator.
export function dashboardStatus(text, detached) {
  const files = [];
  let upstream = null, counts = null;
  for (const record of text.split("\0")) {
    if (record.startsWith("# branch.upstream ")) upstream = record.slice(18);
    else if (record.startsWith("# branch.ab ")) counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
    else if (record.startsWith("? ")) files.push(record.slice(2));
    else if (record[0] === "1" || record[0] === "u") {
      const prefix = /^(?:1 (?:[^ ]+ ){7}|u (?:[^ ]+ ){9})/.exec(record);
      if (prefix) files.push(record.slice(prefix[0].length));
    }
  }
  const sync = detached ? { kind: "detached" } : !upstream ? { kind: "untracked" }
    : counts ? { kind: "tracking", upstream, ahead: Number(counts[1]), behind: Number(counts[2]) }
    : { kind: "gone", upstream };
  return { files, sync };
}

// `git for-each-ref --format='%(refname:short)%09%(upstream:track)' refs/heads` -> branches whose upstream is gone
// (the remote branch was deleted, usually after its PR merged; needs a `git fetch --prune` to notice).
export function goneBranches(text) {
  return new Set(String(text ?? "").split("\n").map((l) => l.split("\t")).filter(([b, track]) => b && track?.includes("[gone]")).map(([b]) => b));
}

// Linked worktrees -> rows for the dialog. A worktree is finished when its folder is missing, its branch
// (or detached commit) is merged into the default branch, or its upstream is gone. One with no commits of
// its own yet (just made) isn't finished: a branch whose reflog has only its creation, or a detached HEAD at
// the default branch's tip. Finished and clean ones start ticked, except a merged one a space still shows
// (merged-by-ancestry can't tell new work from done work); uncommitted changes are never ticked for you;
// locked ones can't be picked.
//   facts: { merged: Set<branch>, gone: Set<branch>, mergedHeads: Set<path>, dirty: Map<path, boolean | null>,
//            fresh: Set<branch> never committed to, baseHead: sha of the default branch, open: Set<path> shown in a space }
export function classify(trees, { merged = new Set(), gone = new Set(), mergedHeads = new Set(), dirty = new Map(), fresh: unborn = new Set(), baseHead = null, open = new Set() } = {}) {
  return trees.filter((w) => !w.main && !w.bare).map((w) => {
    const fresh = w.branch ? unborn.has(w.branch) : Boolean(baseHead) && w.head === baseHead;
    const reason = w.prunable ? "missing"
      : w.branch && gone.has(w.branch) ? "gone"
      : !fresh && (w.branch ? merged.has(w.branch) : mergedHeads.has(w.path)) ? "merged"
      : null;
    const isDirty = !w.prunable && dirty.get(w.path) === true;
    const preselect = reason != null && dirty.get(w.path) !== null && !isDirty && !w.locked && !(reason === "merged" && open.has(w.path));
    return { ...w, reason, dirty: isDirty, open: open.has(w.path), finished: reason != null, selectable: !w.locked, preselect };
  }).sort((a, b) => Number(b.finished) - Number(a.finished) || a.path.localeCompare(b.path));
}

// Home as ~ in paths shown to people.
export function tilde(path, userHome) {
  return userHome && (path === userHome || path.startsWith(`${userHome}/`)) ? `~${path.slice(userHome.length)}` : path;
}
