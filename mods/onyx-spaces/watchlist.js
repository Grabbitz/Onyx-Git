import { dashboardRows, compareRows } from "./dashboard-data.js";

const KEY = "onyx-spaces.watchlist.v1";
export const pinKey = ({ on, repo, path }) => JSON.stringify([on ?? null, repo, path]);
const repoKey = ({ on, repo }) => JSON.stringify([on ?? null, repo]);

export function readPins(storage) {
  let saved;
  try { saved = JSON.parse(storage.getItem(KEY)); } catch { return new Map(); }
  const pins = new Map();
  if (Array.isArray(saved)) for (const p of saved) {
    if (typeof p?.repo !== "string" || !p.repo || typeof p.path !== "string" || !p.path ||
        (p.on != null && typeof p.on !== "string")) continue;
    const pin = { on: p.on ?? null, repo: p.repo, path: p.path, branch: typeof p.branch === "string" ? p.branch : null };
    pins.set(pinKey(pin), pin);
  }
  return pins;
}

export function togglePin(storage, pins, { on, repo, path, branch }) {
  const pin = { on: on ?? null, repo, path, branch };
  const key = pinKey(pin);
  const next = new Map(pins);
  if (!next.delete(key)) next.set(key, pin);
  storage.setItem(KEY, JSON.stringify([...next.values()]));
  return next;
}

export function pinGroups(pins) {
  const groups = new Map();
  for (const pin of pins.values()) {
    const key = repoKey(pin);
    let group = groups.get(key);
    if (!group) {
      group = { on: pin.on ?? undefined, folder: pin.repo, key, pins: new Map() };
      groups.set(key, group);
    }
    group.pins.set(pin.path, pin);
  }
  return groups;
}

export function watchRows(sources, spaces, panes, agents) {
  const pathsByHost = new Map();
  for (const s of sources.values()) {
    if (!s.data || s.gitError) continue;
    if (!pathsByHost.has(s.on)) pathsByHost.set(s.on, new Set());
    for (const path of s.data.owners) pathsByHost.get(s.on).add(path);
  }
  const out = [];
  for (const s of sources.values()) {
    const rows = s.data && !s.gitError
      ? dashboardRows(s.data.rows, spaces, panes, agents, s.on, s.prs, pathsByHost.get(s.on)) : [];
    const byPath = new Map(rows.map((r) => [r.path, r]));
    for (const [path, pin] of s.pins) {
      const r = byPath.get(path);
      const base = { ...pin, pr: null, agents: [], overlap: [], main: false, finished: false, working: false };
      if (!r) {
        const unavailable = Boolean(s.gitError), missing = !unavailable && Boolean(s.data);
        out.push({ ...base, unavailable, attention: unavailable || missing, prunable: missing, loading: !s.gitError && !s.data,
          error: s.gitError || (missing ? "This checkout is no longer registered with Git." : "") });
      } else {
        out.push({ ...base, ...r, prError: s.prError, unavailable: Boolean(r.error) });
      }
    }
  }
  const needsAction = (r) => Number(r.agents[0]?.status === "blocked" || r.pr?.checks === "fail");
  return out.sort((a, b) => needsAction(b) - needsAction(a) || compareRows(a, b));
}
