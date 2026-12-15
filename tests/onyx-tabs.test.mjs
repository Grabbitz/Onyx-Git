// node tests/onyx-tabs.test.mjs — checks quota warnings on agent tabs (onyx-quota's alerts -> a tab's dot and tooltip).
import assert from "assert";
import { load } from "./load.mjs";
const { tabWarning } = load("mods/onyx-tabs/quota.js", ["tabWarning"]);

const now = Date.parse("2026-12-15T12:00:00Z");
const alerts = {
  providers: {
    claude: { name: "Claude", agents: ["claude", "claude-code"], used: 96.4, window: "5h", reset: now + 80 * 60000, level: "crit" },
    codex: { name: "Codex", agents: ["codex"], used: 82, window: "7d", reset: now - 1000, level: "warn" },  // reset since the read
    cursor: { name: "Cursor", agents: ["cursor"], used: 100, window: "month", reset: null, level: "out" },
  },
  spare: [{ id: "kimi", name: "Kimi", agents: ["kimi"], left: 88 }, { id: "zai", name: "Z.AI", agents: [], left: 99 },
    { id: "grok", name: "Grok", agents: ["grok"], left: 40 }],
};
const agent = (key, app = null) => ({ program: { key }, app });

const w = tabWarning(alerts, [agent("shell"), agent("claude")], now);
assert.equal(w.level, "crit");
assert.equal(w.text, "Claude 5h quota at 96% used · resets in 1h 20m\nRoom on: Kimi 88% left, Grok 40% left");  // no-agent providers aren't suggested
assert.equal(tabWarning(alerts, [agent("agent", "claude-code")], now).id, "claude");    // matched by the agent's own report
assert.equal(tabWarning(alerts, [agent("codex")], now), null);                           // stale window: no warning
assert.equal(tabWarning(alerts, [agent("nvim")], now), null);
assert.equal(tabWarning(alerts, [], now), null);
assert.equal(tabWarning(null, [agent("claude")], now), null);
const both = tabWarning(alerts, [agent("claude"), agent("cursor")], now);
assert.equal(both.level, "out");                                                        // the most urgent wins
assert.ok(both.text.startsWith("Cursor month quota used up\n"));
assert.ok(tabWarning({ providers: alerts.providers, spare: [] }, [agent("claude")], now).text.endsWith("No other provider has room right now."));
console.log("onyx-tabs: all checks passed");
