// Where "Check out in worktree" puts a pull request: Herdr's worktree folder (settings.json
// `worktrees.directory`, default ~/.herdr/worktrees) / <repo> / pr-<number>, as Herdr's own
// New worktree dialog lays them out. Pure (no Herdr imports): tests/onyx-prs.test.mjs loads it as text.

// settings.json's text (or null) and that machine's home -> the worktree root, no trailing slash.
export function worktreeRoot(settingsText, userHome) {
  const directory = (settingsText ? JSON.parse(settingsText) : {})?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) throw new Error("worktrees.directory must be a non-empty path.");
  let path = directory.replace(/\\/g, "/");
  if (path === "~" || path.startsWith("~/")) path = userHome.replace(/\\/g, "/").replace(/\/$/, "") + path.slice(1);
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) throw new Error("worktrees.directory must be an absolute path or start with ~/.");
  return path.replace(/\/+$/, "");
}

// git's common dir ("/x/repo/.git", or a bare "/x/repo.git" / "/x/proj/.bare") -> the repo's folder name.
export function repoName(commonDir) {
  const parts = commonDir.replace(/\/+$/, "").replace(/\/\.git$/, "").split("/");
  const last = parts[parts.length - 1];
  return last === ".bare" ? parts[parts.length - 2] : last.replace(/\.git$/, "");
}

export function prWorktreePath(root, repo, number) {
  return `${root}/${repo}/pr-${number}`;
}
