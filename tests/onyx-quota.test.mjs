// node tests/onyx-quota.test.mjs — checks quota-axi parsing without Herdr or a network.
import fs from "fs";
import assert from "assert";
const src = fs.readFileSync(new URL("../mods/onyx-quota/main.js", import.meta.url), "utf8");
const grab = (n) => { const a = src.indexOf("export function " + n); return src.slice(a, src.indexOf("\n}\n", a) + 2).replace("export ", ""); };
const { shortName, parse, parseCredit } = new Function(grab("shortName") + grab("parse(") + grab("parseCredit") + "return { shortName, parse, parseCredit };")();

assert.equal(shortName("five_hour", "session"), "5h");
assert.equal(shortName("seven_day", "week"), "7d");
assert.equal(shortName("gemini_weekly", "Gemini weekly"), "Gem wk");
assert.equal(shortName("claude_gpt_5h", "Claude/GPT 5-hour"), "C/G 5h");

const d = parse(fs.readFileSync(new URL("./quota-fixture.json", import.meta.url), "utf8"));
assert.deepEqual(d.claude.windows.map(w => [w.short, w.used]), [["5h", 42], ["7d", 7]]);
assert.equal(d.claude.error, null);
assert.deepEqual(d.grok.windows.map(w => w.name), ["week"], "product pools are dropped");
assert.equal(d.cursor.keychain, true);
assert.equal(d.cursor.windows.length, 0);
assert.equal(d.kimi.missing, true);
assert.equal(d.kimi.error, "Not set up");

// parseCredit(): a balance (zero included), or the helper's own error.
assert.deepEqual(parseCredit({ stdout: '{"balance": 0}' }), { windows: [], balance: 0, free: null, error: null });
assert.deepEqual(parseCredit({ stdout: '{"balance": 1, "free": {"remaining": 0, "limit": 1000}}' }).free, { remaining: 0, limit: 1000 });
assert.equal(parseCredit({ stdout: "", stderr: "no key\n" }).error, "no key");
assert.equal(parseCredit({ stdout: "{}" }).error, "check-openrouter failed");

// alerts(): providers past 80 / 95 / 100 % used, and the rest with room, most left first.
const { alerts } = new Function(src.slice(src.indexOf("export const WARN"), src.indexOf("const pct")).replace(/export /g, "") + "return { alerts };")();
const now = Date.parse("2026-12-15T12:00:00Z");
const win = (used, reset = null) => ({ name: "5h", short: "5h", used, reset });
const al = alerts({
  claude: { windows: [win(40), win(96)], error: null }, codex: { windows: [win(81)], error: null },
  cursor: { windows: [win(100)], error: null }, kimi: { windows: [win(12)], error: null }, grok: { windows: [win(30)], error: null },
  copilot: { windows: [win(99, now - 1)], error: null },       // its window reset since: stale, no warning
  agy: { windows: [], error: "No quota reported" }, zai: { windows: [win(90)], error: null },
}, ["claude", "codex", "cursor", "kimi", "grok", "copilot", "agy"], now);
assert.deepStrictEqual(Object.fromEntries(Object.entries(al.providers).map(([id, p]) => [id, p.level])), { claude: "crit", codex: "warn", cursor: "out" });
assert.deepStrictEqual(al.providers.claude.agents, ["claude", "claude-code"]);
assert.deepStrictEqual(al.spare.map((s) => [s.id, s.left]), [["kimi", 88], ["grok", 70]]);   // zai isn't shown; agy can't be read
console.log("onyx-quota: all checks passed");
