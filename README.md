# Onyx-Git

A git-first layout for the [Herdr](https://herdr.dev) desktop app: your coding agents in the middle, git one click away on the right, and a quiet bottom strip that tells you where you are, what your agents are doing, and how much plan quota each of them has left.

![Onyx-Git](preview.png)

## What's in it

- **Spaces with their branch.** Every space shows its branch with a branch icon, `main` included, plus ahead/behind.
- **One quiet toolbar.** Icon-only buttons, names on hover, in three groups: tabs (agent view, new) │ Files, Changes, Pull requests, Issues, Worktrees │ Insights.
- **Side panel.** Files, a Zed-style git panel (stage, commit, stash, push, commit graph) and the repo's GitHub issues. Hidden until you open one.
- **History you can skim.** Commits sit under Today, Yesterday, Last 7 days and months; `fix` / `feat` step back so the words lead, merges read `Merge #38 branch-name`, and branches and tags get their own line instead of squeezing the subject. Hover a commit for its full message, author and hash.
- **Pull requests page, T3-style.** The toolbar's PR button swaps the work area for your pull requests and shows an **amber badge** when reviews are waiting. Lists are **Review requested → Assigned → Authored** (deduped), with failing checks floated up. Searchable (`label:bug` works), with Sort, Filters (state, hide drafts) and a scope switch (all repos / the focused folder's repo). Pick one for Summary / Timeline / Code. Actions: **Check out** (solid primary; switches to a matching space when needed), **In worktree** (checks the PR out in its own git worktree and opens it as a space, so uncommitted work in your main space stays put), Open on GitHub, Copy URL, Approve / Comment / Request changes, and **Ask agent** (starts a review tab or copies the prompt). Selected rows use raised + hairline; empty/loading states teach instead of saying nothing. Click a tab, or the button again, to go back.
- **Issue → Worktree → Agent.** Open **Issues → Start from issue…**, choose an open issue (or enter its number) and pick an installed agent. Onyx starts it in a separate worktree from the GitHub repository’s default branch, with the issue and its recent comments. The agent is asked to commit locally and stop. Reopen that issue to view the committed diff, then explicitly confirm **Push & create PR** with `Closes #…`. This workflow requires `origin` to point to the issue’s repository; it does not push to a fork.
- **PR Review Progress.** In Code, mark files viewed, see the count, and use **Next unviewed** to continue. Progress stays on this machine per PR. After a push, a file whose patch changed appears unviewed.
- **gh accounts.** The header's account button lists every account from `gh auth status`: click one to make it `gh`'s active account (the lists reload as that account), or add one with `gh auth login`. Bind a repo to the active account (for the focused folder's repo or the picked PR's): when `gh` is on another account, that repo's Approve / Comment / Request changes wait, an amber note names the right account, and one click switches. Bindings stay on this machine.
- **Agents fix what the PR needs.** **Fix CI · n** (shown when checks fail) reads the failing GitHub Actions jobs' failed-step logs (`gh run view --log-failed`) and **Address reviews** (shown once someone has reviewed) reads the unresolved review threads; each starts an agent tab with a structured prompt in the PR's space (its worktree first) — the agent working there, else your first installed one — or copies the prompt when no agent can start or no space is that repo (these agents commit and push, so they never start in another repo).
- **In-app diff.** The Code tab renders `gh pr diff` itself: old/new line numbers, add/delete washes, light syntax colouring, a file list that jumps to each file, fold per file or all, and **Send diff to agent** / **Send file to agent**. Very long diffs stop drawing after 5,000 lines; Send still sends past that, up to about 23,000 characters, then tells the agent to run `gh pr diff` for the rest.
- **Worktree spaces.** The Spaces heading's branch button makes a **new worktree space** for the shown repo (Herdr's own worktree dialog). Right-click a space for New worktree space, Open worktree, Remove this worktree and **Clean up worktrees…**: every linked worktree with why it looks finished (folder missing, branch deleted upstream, merged), finished clean ones ticked, uncommitted work never ticked for you; Fetch runs `git fetch --prune` first, Remove closes their spaces, removes only the ticked ones (a missing folder just loses its records).
- **Worktree Dashboard.** Open it from the toolbar or `cmd-shift-w`. The current Space’s repo shows its main checkout and linked worktrees, including ones without a Space. Filter by working agents, items that need attention, finished work, or files with uncommitted changes in more than one checkout. Click a branch to open its Space, an agent to focus it, a change count to view the diff, or a PR to review it in Onyx-Git. **Fix CI** starts the existing workflow only when the worktree is open and still on the PR’s current branch and commit. **New worktree** and **Clean up** use the existing dialogs.
- **Worktree Watchlist.** In the Worktree Dashboard, pin a checkout from **Current repo**, then open **Watchlist** to see pins across repositories and hosts without switching Spaces. Blocked agents and failed CI rise to the top. Click through to a Space, agent, diff or PR as usual. Pins stay on this machine; missing or unavailable checkouts stay visible until unpinned. Only the open view is polled.
- **Branch Sync Status.** In **Current repo** and **Watchlist**, Sync shows `↑` commits ahead and `↓` behind the branch’s upstream, or distinguishes **In sync**, **No upstream**, **Upstream gone**, and **Detached HEAD**. Hover to see the comparison. It uses local Git refs, not a live remote check.
- **Bottom-left: where you are and what's running.** The focused pane's folder, branch, ↑ahead ↓behind and changed files; then `2 working 12:04` (with the longest-running agent's clock), `1 needs you` in amber, `done` and `idle`. Click it to jump to the agent that needs you.
- **Bottom-right: quota, Orca-style.** One slim bar and percentage per provider — Claude, Codex, Cursor, Copilot, Antigravity, Grok, Kimi, OpenCode, Z.AI and more. Hover for every window and its reset; click for an overview sorted tightest first; the slider button picks providers and switches between **% used** and **% left**. Amber from 80 % used, stronger attention colour from 95 %. Failed checks and real errors stay red.
- **Tabs with timers and quota.** A tab whose agent is working shows how long it has been at it. When the provider that tab's agent runs on passes 80 % of its quota (amber), 95 % (stronger) or runs out (red), a small dot appears; hover it for the window, its reset and the providers that still have room.
- **Onyx theme.** A deep blue-black dark theme aligned with Herdr's quiet chrome: amber for attention / needs-you, green for ok, red only for failure (light mode falls back to Herdr's Paper).

![The Pull requests page: review requests first, a failing check offers Fix CI, Address reviews and In worktree next to Check out](preview-prs.png)

![The Code tab: the PR's diff in-app with line numbers, folding and Send to agent](preview-prs-code.png)

Both screenshots use made-up demo pull requests.

A clickable HTML mock of the polish lives at [`preview/prs-polish.html`](preview/prs-polish.html).

## Install

```sh
git clone https://github.com/Grabbitz/Onyx-Git.git
cd Onyx-Git
./install.sh
herdr-app do layout.switch --name onyx-git
```

The installer copies the layout, theme and mods into `~/.config/herdr-app` (or `$HERDR_APP_HOME`), fetches the panels it uses from their authors' repos, merges `keys.json`, and runs `herdr-app check` on every mod. It never overwrites a mod it didn't put there; Onyx-Git's own `onyx-*` mods are updated in place, so `git pull && ./install.sh` updates it. The Lazygit panel is gone (open a terminal beside your work instead); an old install keeps an unused `mods/lazygit-panel` you can delete. `ctrl-shift-l` switches back to any other layout.

**Needs:** Herdr 0.1.15 or newer, `git`, `python3`. For the panels: [`quota-axi`](https://github.com/kunchenguid/quota-axi) (`npm i -g quota-axi`) and the GitHub CLI `gh` signed in (`gh auth login`), which the Issues panel and the Pull requests page both use. The Pull requests page borrows its icons from the `gh-prs` mod, which the installer fetches: with `--no-deps` they are missing unless you already have it.

**Keychain (macOS):** Claude Code, Cursor and Copilot keep their sign-in in the Keychain. Click the provider in the quota overview → **Allow Keychain** → *Always Allow*, once.

**Worktrees:** worktree spaces and **In worktree** checkouts go where Herdr's own New worktree dialog puts them: `<worktrees.directory>/<repo>/<branch>` (PR checkouts as `pr-<number>`), default `~/.herdr/worktrees`. Change it in `~/.config/herdr-app/settings.json`: `"worktrees": { "directory": "~/Developer/worktrees" }`.

**Update:** `git pull && ./install.sh`. Herdr reloads the mods while it runs.

**History look on an existing install:** the installer never touches a `git-changes` you already have. To get the new History, move `~/.config/herdr-app/mods/git-changes` away and run `./install.sh` again.

## Keys

| Key | Does |
| --- | --- |
| `cmd-shift-b` | Sidebar: Spaces + Agents ↔ Focus |
| `cmd-shift-a` | Agent view on/off |
| `cmd-alt-b` | Side panel on/off |
| `cmd-shift-s` | Settle the agent in view (Focus) |
| `cmd-shift-w` | Worktree Dashboard on/off |

## What it runs

- `onyx-spaces`: read-only `git rev-parse` / `symbolic-ref` / `rev-list` in your spaces' folders; Clean up worktrees reads `git worktree list`, `git branch --merged` and `git status`, and only changes anything (`git fetch --prune`, `git worktree remove` on the ticked ones) when you press Fetch or Remove. `onyx-status`: read-only `git status` in the focused folder, every 5 s while the window is in front.
- `onyx-prs`: `gh api graphql` (your PR lists, every 45 s while the page is open and every 3 minutes otherwise, for the badge), `gh pr view` / `gh pr diff` for the one you pick (read again with the list while the page is open; the diff only after a push or a new base), `gh pr review` when you press Approve or send a note, `gh pr checkout` when you press Check out (in a new `git worktree add` for In worktree), `gh auth status` / `gh auth switch` for the account button, `gh run view --log-failed` for Fix CI and one `gh api graphql` for Address reviews. Nothing else leaves your machine.
- **Worktree Dashboard**: while open, reads `git worktree list`, branch refs and read-only `git status` (every 8 s), and uses `gh repo view` / `gh api graphql` to fetch PR and check status (every 45 s). No file contents or local paths are sent to GitHub.
- `onyx-quota`: `quota-axi --json` every 2 minutes (one call for all providers). quota-axi reads each agent's local sign-in and asks that provider's own usage endpoint; nothing goes anywhere else. It finds `node` and `quota-axi` through your login shell once. If a `check-openrouter` command is on your PATH, OpenRouter shows the account balance and free-model requests left today from `check-openrouter --json` (`{"balance": <USD>, "free": {"remaining": <n>, "limit": <n>}}`, `free` may be null) instead.
- The fetched panels run what their READMEs say (`gh`, `git`, a local Node helper for Insights).

## Develop

Pure logic lives in plain modules next to each mod's `main.js` (`onyx-prs/diff.js`, `agentic.js`, `accounts.js`, `worktree.js`; `onyx-spaces/worktrees.js`, `dashboard-data.js`; `onyx-tabs/quota.js`) and is tested without Herdr:

```sh
node --test tests/*.test.mjs
for m in mods/onyx-*; do herdr-app check "$m"; done
```

`herdr-app check` only draws a mod's first view (not virtual-list rows, popups or later states), so also try changes in the app. It writes `gpui-kit.d.ts` / `jsconfig.json` into the mod folder; don't commit those.

GitHub Actions runs the tests on Ubuntu and macOS for every pull request and push to `main`, plus ShellCheck on `install.sh`. They include a syntax check of every mod and `install.sh --no-deps` into a throwaway folder. It can't run `herdr-app check`, so run that yourself.

## Credits

Built on [herdr-t3](https://github.com/JinJieBeWater/herdr-t3) by JinJieBeWater, itself built on Herdr's shipped mods. The Pull requests page is Onyx-Git's own, after T3 Code's. Panels by [jankeesvw](https://github.com/jankeesvw/herdr-issues), [aBER0724](https://github.com/aBER0724/herdr-git-changes), [GaganSD](https://github.com/GaganSD/coding-agent-toolkit) and [mrolafsson](https://github.com/mrolafsson/herdr-github) (its pull request popup stays installed as `gh-prs`, the fallback for layouts without the page). Quota via [quota-axi](https://github.com/kunchenguid/quota-axi). The quota strip's look follows [Orca](https://www.onorca.dev)'s usage tracking. See [NOTICE](NOTICE).

[RECIPE.md](RECIPE.md) is the brief to rebuild it from scratch. Apache-2.0.
