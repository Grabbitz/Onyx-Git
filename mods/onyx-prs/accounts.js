// gh accounts and per-repo bindings for the PR page's account switcher.
// Pure (no Herdr imports): tests/onyx-prs.test.mjs loads it as text.

export const BINDINGS = "onyx-prs.bindings"; // localStorage: { "owner/name": { login, host } }

// `gh auth status --json hosts`, or its text on an older gh -> [{ host, login, active, ok }].
export function parseAccounts(out) {
  const text = String(out ?? "").trim();
  if (text.startsWith("{")) {
    try {
      const hosts = JSON.parse(text).hosts ?? {};
      return Object.entries(hosts).flatMap(([host, list]) => (list ?? []).map((a) => ({
        host: a.host ?? host, login: a.login, active: Boolean(a.active), ok: a.state === "success" }))).filter((a) => a.login);
    } catch { /* fall through to the text form */ }
  }
  const list = [];
  for (const line of text.split("\n")) {
    const m = /(Logged in to|Failed to log in to) (\S+) account (\S+)/.exec(line);
    if (m) { list.push({ host: m[2], login: m[3], active: false, ok: m[1] === "Logged in to" }); continue; }
    const a = /Active account: (true|false)/.exec(line);
    if (a && list.length) list[list.length - 1].active = a[1] === "true";
  }
  return list;
}

export function activeLogin(accounts, host = "github.com") {
  return accounts.find((a) => a.active && a.host === host)?.login ?? "";
}

// bindings: { "owner/name" (lower case): { login, host } }. The login a write on `repo` should use
// when gh's active one differs, else null.
export function boundMismatch(bindings, repo, active) {
  const want = repo ? bindings?.[repo.toLowerCase()]?.login : null;
  return want && active && want.toLowerCase() !== active.toLowerCase() ? want : null;
}

export function bindRepo(bindings, repo, login, host = "github.com") {
  const next = { ...bindings };
  if (login) next[repo.toLowerCase()] = { login, host };
  else delete next[repo.toLowerCase()];
  return next;
}
