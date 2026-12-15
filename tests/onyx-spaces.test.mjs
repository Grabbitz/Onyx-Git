// node tests/onyx-spaces.test.mjs — checks the worktree parsing behind Spaces' Clean up worktrees dialog.
import assert from "assert";
import { load } from "./load.mjs";
const { parseWorktrees, goneBranches, classify, inside, tilde } = load("mods/onyx-spaces/worktrees.js",
  ["parseWorktrees", "goneBranches", "classify", "inside", "tilde"]);

const porcelain = [
  "worktree /r/app\nHEAD aaa\nbranch refs/heads/main",
  "worktree /w/app/feat\nHEAD bbb\nbranch refs/heads/feat",
  "worktree /w/app/pr-7\nHEAD ccc\ndetached",
  "worktree /w/app/old\nHEAD ddd\nbranch refs/heads/old\nprunable gitdir file points to non-existent location",
  "worktree /w/app/keep\nHEAD eee\nbranch refs/heads/keep\nlocked on a USB drive",
  "worktree /w/app/wip\nHEAD fff\nbranch refs/heads/wip",
  "worktree /w/app/gone\nHEAD ggg\nbranch refs/heads/gone-br",
].join("\n\n") + "\n";
const trees = parseWorktrees(porcelain);
assert.equal(trees.length, 7);
assert.deepStrictEqual(trees[0], { path: "/r/app", head: "aaa", branch: "main", main: true, bare: false, detached: false, locked: null, prunable: false });
assert.equal(trees[2].detached, true);
assert.equal(trees[3].prunable, true);
assert.equal(trees[4].locked, "on a USB drive");

const gone = goneBranches("main\t\nfeat\t[ahead 1]\ngone-br\t[gone]\nwip\t[behind 2]\n");
assert.deepStrictEqual([...gone], ["gone-br"]);

const rows = classify(trees, {
  merged: new Set(["feat", "wip"]),
  gone,
  mergedHeads: new Set(["/w/app/pr-7"]),
  dirty: new Map([["/w/app/wip", true], ["/w/app/feat", false], ["/w/app/keep", false]]),
  baseHead: "zzz",
});
const by = Object.fromEntries(rows.map((r) => [r.path.split("/").pop(), r]));
assert.ok(!("app" in by));                                          // the main checkout is never offered
assert.deepStrictEqual([by.feat.reason, by.feat.preselect], ["merged", true]);
assert.deepStrictEqual([by["pr-7"].reason, by["pr-7"].preselect], ["merged", true]);   // detached, its commit merged
assert.deepStrictEqual([by.old.reason, by.old.preselect], ["missing", true]);
assert.deepStrictEqual([by.gone.reason, by.gone.preselect], ["gone", true]);
assert.deepStrictEqual([by.wip.reason, by.wip.dirty, by.wip.preselect], ["merged", true, false]);   // uncommitted work is never ticked for you
assert.deepStrictEqual([by.keep.reason, by.keep.selectable, by.keep.preselect], [null, false, false]);
assert.deepStrictEqual(rows.map((r) => r.finished), [true, true, true, true, true, false]);     // finished first

// A branch never committed to was just made: not finished, though git calls it merged. A detached
// worktree at the default branch's tip likewise. A merged one a space shows isn't ticked for you
// (ancestry can't tell new work from done work); a gone one still is.
const later = Object.fromEntries(classify(trees, { merged: new Set(["feat", "wip"]), gone, fresh: new Set(["feat"]), baseHead: "ccc",
  open: new Set(["/w/app/gone", "/w/app/wip"]), mergedHeads: new Set(["/w/app/pr-7"]) }).map((r) => [r.path.split("/").pop(), r]));
assert.deepStrictEqual([later.feat.reason, later.feat.preselect], [null, false]);
assert.deepStrictEqual([later["pr-7"].reason, later["pr-7"].preselect], [null, false]);
assert.deepStrictEqual([later.wip.reason, later.wip.open, later.wip.preselect], ["merged", true, false]);
assert.deepStrictEqual([later.gone.reason, later.gone.preselect], ["gone", true]);

assert.ok(inside("/w/app/feat/src", "/w/app/feat"));
assert.ok(!inside("/w/app/feature", "/w/app/feat"));
assert.ok(!inside(null, "/w"));
assert.equal(tilde("/Users/me/wt/x", "/Users/me"), "~/wt/x");
assert.equal(tilde("/Users/meow/x", "/Users/me"), "/Users/meow/x");
console.log("onyx-spaces: all checks passed");
