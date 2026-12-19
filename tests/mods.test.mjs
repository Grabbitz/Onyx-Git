// node tests/mods.test.mjs — every mod parses: JavaScript syntax, its imports from its own files, JSON. The other
// tests load only parts of the mods, and `herdr-app check` needs the app, so a typo elsewhere would go unseen.
import assert from "assert";
import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = fileURLToPath(new URL("..", import.meta.url));
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = ["mods", "patches", "layouts", "themes"].flatMap((d) => walk(path.join(root, d)));
const scripts = files.filter((f) => f.endsWith(".js"));
assert.ok(scripts.length > 10);

for (const file of scripts) {
  const name = path.relative(root, file), src = fs.readFileSync(file, "utf8");
  // Through stdin: `node --check file.js` passes a broken ES module when no package.json says it is one.
  const r = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: src, encoding: "utf8" });
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  for (const [, names, from] of src.matchAll(/^import \{([^}]+)\} from "(\.[^"]+)";/gm)) {
    const target = path.join(path.dirname(file), from);
    assert.ok(fs.existsSync(target), `${name} imports ${from}, which doesn't exist`);
    const there = fs.readFileSync(target, "utf8");
    for (const n of names.split(",").map((s) => s.trim().split(" as ")[0]).filter(Boolean)) {
      assert.match(there, new RegExp(`^export (async )?(function|const|let|class) ${n}\\b`, "m"), `${name} imports ${n}, which ${from} doesn't export`);
    }
  }
}

for (const file of [...files.filter((f) => f.endsWith(".json")), path.join(root, "keys.json")]) {
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, "utf8")), path.relative(root, file));
}

// The pane header's own check.
const pane = spawnSync(process.execPath, [path.join(root, "mods/t3-pane/check-pane.cjs")], { encoding: "utf8" });
assert.equal(pane.status, 0, pane.stderr);
console.log("mods: all checks passed");
