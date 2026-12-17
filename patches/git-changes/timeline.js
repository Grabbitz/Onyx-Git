// Onyx-Git's History timeline, with no herdr imports so node can test it: date sections between the
// commits, and subjects split into a quiet lead ("fix", "Merge #38") and the words that matter.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n) => String(n).padStart(2, "0");

// The section a time (unix seconds) falls in, and how a row in it says when.
export function placeInTime(time, now = new Date()) {
  const d = new Date(time * 1000), midnight = (back) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d >= midnight(0)) return { section: "Today", when: clock };
  if (d >= midnight(1)) return { section: "Yesterday", when: clock };
  if (d >= midnight(6)) return { section: "Last 7 days", when: DAYS[d.getDay()] };
  const month = MONTHS[d.getMonth()], year = d.getFullYear();
  return { section: year === now.getFullYear() ? month : `${month} ${year}`, when: `${month.slice(0, 3)} ${d.getDate()}` };
}

// What the list draws, top to bottom: { section, at } headers and { at, when } commits (`at` indexes
// `commits`). A day is said once per run. Skewed clocks never reopen a newer section.
export function timeline(commits, now = new Date()) {
  const items = [];
  let oldest = Infinity, section = null, said = null;
  commits.forEach((c, at) => {
    if (c.uncommitted) { items.push({ at, when: "" }); return; }
    oldest = Math.min(oldest, c.committed ?? c.time);
    const place = placeInTime(oldest, now);
    if (place.section !== section) { section = place.section; said = null; items.push({ section, at }); }
    items.push({ at, when: place.when === said ? "" : place.when });
    said = place.when;
  });
  return items;
}

export function splitSubject(subject) {
  let m = /^Merge pull request (#\d+) from [^/\s]+\/(\S+)$/.exec(subject);
  if (m) return { lead: `Merge ${m[1]}`, text: m[2] };
  m = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject);
  if (m) return { lead: "Merge", text: m[1] };
  m = /^((?:feat|fix|docs|chore|refactor|test|perf|style|build|ci|revert)(?:\([^)]*\))?!?):\s+(.+)$/i.exec(subject);
  return m ? { lead: m[1], text: m[2] } : { lead: "", text: subject };
}
