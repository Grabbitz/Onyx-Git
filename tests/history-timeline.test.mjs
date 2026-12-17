// node tests/history-timeline.test.mjs — the date sections and subjects of the History tab (patches/git-changes).
import assert from "assert";
import { load } from "./load.mjs";
const { timeline, splitSubject } = load("patches/git-changes/timeline.js", ["timeline", "splitSubject"]);

const now = new Date(2026, 11, 17, 10, 0), at = (...d) => new Date(...d).getTime() / 1000;
const items = timeline([
  { uncommitted: true },
  { time: at(2026, 11, 17, 9, 5) },
  { time: at(2026, 11, 16, 23, 59) },
  { time: at(2026, 11, 17, 8, 0) }, // a skewed clock stays in the section it sits under
  { time: at(2026, 11, 11, 0, 0) },
  { time: at(2026, 11, 10, 12, 0) },
  { time: at(2026, 11, 10, 11, 0) },
  { time: at(2020, 0, 1), committed: at(2026, 10, 2) }, // rebased: placed by its commit date
  { time: at(2025, 10, 2) },
], now);
assert.deepStrictEqual(items.map((i) => i.section ?? `${i.at} ${i.when}`), [
  "0 ", "Today", "1 09:05", "Yesterday", "2 23:59", "3 ", "Last 7 days", "4 Fri",
  "December", "5 Dec 10", "6 ", "November", "7 Nov 2", "November 2025", "8 Nov 2"]);

assert.deepStrictEqual(splitSubject("Merge pull request #38 from org/fix/order"), { lead: "Merge #38", text: "fix/order" });
assert.deepStrictEqual(splitSubject("Merge branch 'dev' into main"), { lead: "Merge", text: "dev" });
assert.deepStrictEqual(splitSubject("feat(api)!: add x"), { lead: "feat(api)!", text: "add x" });
assert.deepStrictEqual(splitSubject("Note: keep this"), { lead: "", text: "Note: keep this" });
console.log("history-timeline: all checks passed");
