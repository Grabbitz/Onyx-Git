// The Code tab's diff: unified-diff rows with line numbers, per-file pieces to hand an agent,
// and light syntax tokens. Pure (no Herdr imports): tests/onyx-prs.test.mjs loads it as text.

export const MAX_DIFF_ROWS = 5000;

// A unified diff -> rows, capped at MAX_DIFF_ROWS (then one "note" row):
//   { t: "file", path, file, add, del }          one per file; `file` is its index
//   { t: "hunk", text, file }                    the "@@ -1,2 +1,3 @@ fn" line
//   { t: "add" | "del" | "ctx", text, file, o, n } the code without its +/-/space; o/n old/new line, null where absent
//   { t: "note", text, file }                    a binary file, or the cut
// Every row also has `k`, its index: the diff viewer's stable key while files fold.
export function parseDiff(text) {
  const rows = [];
  let f = null, inHunk = false, o = 0, n = 0;
  for (const line of text.split("\n")) {
    if (rows.length >= MAX_DIFF_ROWS) { rows.push({ t: "note", text: "… diff cut here: open it on GitHub for the rest", file: f?.file ?? 0 }); break; }
    if (line.startsWith("diff --git ")) {
      f = { t: "file", path: line.slice(11).split(" b/").pop(), file: f ? f.file + 1 : 0, add: 0, del: 0 };
      rows.push(f);
      inHunk = false;
      continue;
    }
    if (!f) continue;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) { o = Number(h[1]); n = Number(h[2]); inHunk = true; rows.push({ t: "hunk", text: line, file: f.file }); continue; }
    if (!inHunk) { // index / ---/+++ / mode lines
      if (line.startsWith("Binary files ")) rows.push({ t: "note", text: "Binary file changed", file: f.file });
      continue;
    }
    const c = line[0];
    if (c === "+") { f.add++; rows.push({ t: "add", text: line.slice(1), file: f.file, o: null, n: n++ }); }
    else if (c === "-") { f.del++; rows.push({ t: "del", text: line.slice(1), file: f.file, o: o++, n: null }); }
    else if (c === " ") rows.push({ t: "ctx", text: line.slice(1), file: f.file, o: o++, n: n++ });
  }
  rows.forEach((r, i) => { r.k = i; });
  return rows;
}

export function filePaths(rows) {
  return rows.filter((r) => r.t === "file").map((r) => r.path);
}

// The whole diff, uncapped, one piece per file in diff order: { path, text, add, del }.
// Indexes match parseDiff's `file`.
export function splitDiff(text) {
  const out = [];
  for (const part of text.split(/^(?=diff --git )/m)) {
    if (!part.startsWith("diff --git ")) continue;
    const end = part.indexOf("\n");
    let add = 0, del = 0, inHunk = false;
    for (const line of part.split("\n")) {
      if (line.startsWith("@@")) inHunk = true;
      else if (inHunk && line[0] === "+") add++;
      else if (inHunk && line[0] === "-") del++;
    }
    out.push({ path: part.slice(11, end < 0 ? undefined : end).split(" b/").pop(), text: part, add, del });
  }
  return out;
}

// Rows with collapsed files' bodies left out (their headers stay).
export function visibleRows(rows, collapsed) {
  if (!collapsed?.size) return rows;
  return rows.filter((r) => r.t === "file" || !collapsed.has(r.file));
}

// Is the diff read at `diff.rev` behind the PR's `rev` now? One still loading without a rev takes the
// PR's when it arrives; one that never got a rev is read again.
export function diffOutdated(diff, rev) {
  if (!diff || !rev || (diff.loading && !diff.rev)) return false;
  return diff.rev !== rev;
}

// The picked file and folds (file indexes) carried from an old diff to a new one, matched by path.
export function carryFiles(before, after, picked, collapsed) {
  const at = new Map(after.map((f, i) => [f.path, i]));
  const move = (i) => at.get(before?.[i]?.path) ?? null;
  return { picked: picked == null ? null : move(picked), collapsed: new Set([...collapsed].map(move).filter((i) => i != null)) };
}

const C_LIKE = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx", "go", "rs", "java", "c", "h", "cc", "cpp", "hpp", "cs",
  "swift", "kt", "kts", "scala", "dart", "php", "css", "scss", "less", "zig", "proto", "gradle"]);
const HASH = new Set(["py", "rb", "sh", "bash", "zsh", "fish", "yml", "yaml", "toml", "pl", "r", "ex", "exs", "nix",
  "makefile", "dockerfile", "conf", "ini", "cmake", "tf", "gitignore", "env"]);
const DASH = new Set(["sql", "lua", "hs", "elm"]);
const DATA = new Set(["json", "jsonc", "json5", "lock"]);

// A path -> how its comments look: "c" (// and /* */), "hash" (#), "dash" (--), "data" (JSON), or null (plain).
export function langOf(path) {
  const name = String(path ?? "").split("/").pop().toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : name;
  if (C_LIKE.has(ext)) return "c";
  if (HASH.has(ext)) return "hash";
  if (DASH.has(ext)) return "dash";
  if (DATA.has(ext)) return "data";
  return null;
}

const KEYWORDS = new Set(("as async await break case catch class const continue def default defer del do elif else enum " +
  "except export extends false final fn for from func function go if impl import in interface is let match mod module mut " +
  "new nil none None null package pass private protected pub public raise return self static struct super switch this " +
  "throw trait true True try type typeof undefined use val var void when where while with yield False").split(" "));
const DATA_WORDS = new Set(["true", "false", "null"]);
const STRING = String.raw`"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\x60(?:[^\x60\\]|\\.)*\x60?`;
const COMMENT = { c: String.raw`\/\/.*$|\/\*.*?(?:\*\/|$)`, hash: "#.*$", dash: "--.*$" };
const PATTERNS = {};
const pattern = (lang) => (PATTERNS[lang] ??= new RegExp(
  `(${COMMENT[lang] ?? "(?!)"})|(${STRING})|(\\b\\d[\\w.]*\\b)|([A-Za-z_$][\\w$]*)`, "g"));

// One line of code -> [{ k: "txt" | "kw" | "str" | "num" | "com", s }] for colouring. Line-local
// (a block comment opened on an earlier line isn't known); long lines stay plain.
export function tokens(text, lang) {
  if (!lang || text.length > 400) return [{ k: "txt", s: text }];
  const out = [];
  const push = (k, s) => { if (!s) return; const last = out[out.length - 1]; if (last?.k === k) last.s += s; else out.push({ k, s }); };
  const re = pattern(lang);
  re.lastIndex = 0;
  let at = 0, m;
  while ((m = re.exec(text))) {
    push("txt", text.slice(at, m.index));
    const [all, com, str, num, word] = m;
    if (com) push("com", com);
    else if (str) push("str", str);
    else if (num) push("num", num);
    else push((lang === "data" ? DATA_WORDS : KEYWORDS).has(word) ? "kw" : "txt", word ?? all);
    at = m.index + all.length;
    if (!all.length) re.lastIndex++;
  }
  push("txt", text.slice(at));
  return out;
}
