// node tests/install.test.mjs — runs `install.sh --no-deps` into throwaway Herdr homes: a fresh one, one with your own
// changes, and none. PATH leaves out a real herdr-app; a stub stands in for it.
import assert from "assert";
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "onyx-install-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const walk = (dir, at = "") => fs.readdirSync(path.join(dir, at), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(dir, path.join(at, e.name)) : [path.join(at, e.name)])).sort();
const same = (a, b) => {
  assert.deepStrictEqual(walk(b), walk(a), b);
  for (const f of walk(a)) assert.ok(fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))), path.join(b, f));
};
const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const install = (home, bin) => spawnSync(path.join(root, "install.sh"), ["--no-deps"],
  { encoding: "utf8", env: { HOME: tmp, HERDR_APP_HOME: home, PATH: [bin, "/usr/bin", "/bin"].filter(Boolean).join(":") } });
const mods = fs.readdirSync(path.join(root, "mods")).sort();

// Fresh: the layout, the theme and every mod in the repo (one missing from install.sh's lists fails here).
const fresh = path.join(tmp, "fresh");
fs.mkdirSync(fresh);
let r = install(fresh);
assert.equal(r.status, 0, r.stdout + r.stderr);
assert.deepStrictEqual(fs.readdirSync(path.join(fresh, "mods")).sort(), mods);
for (const m of mods) same(path.join(root, "mods", m), path.join(fresh, "mods", m));
for (const f of ["layouts/onyx-git.json", "layouts/onyx-git.png", "themes/onyx-git.json"]) {
  assert.ok(fs.readFileSync(path.join(root, f)).equals(fs.readFileSync(path.join(fresh, f))), f);
}
assert.deepStrictEqual(json(path.join(fresh, "keys.json")), json(path.join(root, "keys.json")));

// Yours: your keys, other mods and a changed t3-* mod stay; an onyx-* mod is replaced whole.
const yours = path.join(tmp, "yours");
const [section, keys] = Object.entries(json(path.join(root, "keys.json")))[0];
const [first, ...others] = Object.keys(keys);
write(path.join(yours, "keys.json"), JSON.stringify({ global: { "cmd-k": "mine" }, [section]: { [first]: "mine" } }));
write(path.join(yours, "mods/t3-agents/main.js"), "mine");
write(path.join(yours, "mods/other/main.js"), "mine");
write(path.join(yours, "mods/onyx-prs/old.js"), "stale");
// herdr-app is there and one mod fails its check: install.sh says which, and still finishes.
const bin = path.join(tmp, "bin");
write(path.join(bin, "herdr-app"), '#!/bin/sh\ncase "$2" in */onyx-tabs) exit 1;; esac\n');
fs.chmodSync(path.join(bin, "herdr-app"), 0o755);
for (let run = 0; run < 2; run++) { // again: updating changes nothing more
  r = install(yours, bin);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const merged = json(path.join(yours, "keys.json"));
  assert.deepStrictEqual(merged.global, { "cmd-k": "mine" });
  assert.equal(merged[section][first], "mine");
  for (const k of others) assert.equal(merged[section][k], keys[k]);
  assert.deepStrictEqual(walk(path.join(yours, "mods/t3-agents")), ["main.js"]);
  assert.equal(fs.readFileSync(path.join(yours, "mods/t3-agents/main.js"), "utf8"), "mine");
  assert.equal(fs.readFileSync(path.join(yours, "mods/other/main.js"), "utf8"), "mine");
  same(path.join(root, "mods/onyx-prs"), path.join(yours, "mods/onyx-prs"));
  assert.match(r.stdout, /FAILED onyx-tabs/);
  assert.match(r.stdout, /ok {5}onyx-prs/);
  assert.match(r.stdout, /Done\./);
}

// No Herdr home: it stops, and makes nothing.
r = install(path.join(tmp, "none"));
assert.equal(r.status, 1);
assert.match(r.stdout, /No Herdr home/);
assert.ok(!fs.existsSync(path.join(tmp, "none")));
console.log("install: all checks passed");
