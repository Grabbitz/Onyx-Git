// Quota warnings on agent tabs, from onyx-quota's shared "onyx-quota.alerts" (see its alerts()).
// Pure (no Herdr imports): tests/onyx-tabs.test.mjs loads it as text.

const RANK = { warn: 1, crit: 2, out: 3 };

function until(ms, now) {
  const m = Math.ceil((ms - now) / 60000);
  if (m <= 0) return "now";
  const d = Math.floor(m / 1440), h = Math.floor(m / 60) % 24;
  return d ? `${d}d ${h}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

const spends = (entry, agent) => {
  const names = [agent.program?.key, agent.app].filter(Boolean).map((s) => s.toLowerCase());
  return entry.agents.some((k) => names.includes(k));
};

// The agents in one tab -> the most urgent warning about the quota they run on, or null:
//   { level: "warn" | "crit" | "out", id, text }   text: the tooltip, with other providers that have room.
export function tabWarning(alerts, tabAgents, now = Date.now()) {
  if (!alerts?.providers || !tabAgents?.length) return null;
  let hit = null;
  for (const [id, p] of Object.entries(alerts.providers)) {
    if (p.reset && p.reset <= now) continue; // reset since the last read
    if (!tabAgents.some((a) => spends(p, a)) || (hit && RANK[hit.p.level] >= RANK[p.level])) continue;
    hit = { id, p };
  }
  if (!hit) return null;
  const { id, p } = hit;
  const used = p.level === "out" ? "used up" : `at ${Math.round(p.used)}% used`;
  const reset = p.reset ? ` · resets in ${until(p.reset, now)}` : "";
  const spare = (alerts.spare ?? []).filter((s) => s.id !== id && s.agents.length).slice(0, 3);
  const tip = spare.length ? `\nRoom on: ${spare.map((s) => `${s.name} ${s.left}% left`).join(", ")}` : "\nNo other provider has room right now.";
  return { level: p.level, id, text: `${p.name} ${p.window} quota ${used}${reset}${tip}` };
}
