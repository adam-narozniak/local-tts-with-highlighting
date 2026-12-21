const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const repo = path.resolve(__dirname, "../..");
const extensionPath = path.join("dist", require("../../package.json").name);

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tts sync "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const primary = path.join(root, "primary checkout");
  const linked = path.join(root, "linked checkout");
  fs.mkdirSync(path.join(primary, "scripts"), { recursive: true });
  for (const file of ["package.json", "scripts/extension-paths.js", "scripts/sync-dist-to-main.sh"]) {
    fs.copyFileSync(path.join(repo, file), path.join(primary, file));
  }
  fs.writeFileSync(path.join(primary, "source.txt"), "primary source");
  const git = (...args) => execFileSync("git", ["-C", primary, ...args], { stdio: "pipe" });
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", "Fixture");
  git("worktree", "add", "-b", "feature", linked);
  function build(checkout, content) {
    const dist = path.join(checkout, extensionPath);
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, "manifest.json"), '{"manifest_version":3}');
    fs.writeFileSync(path.join(dist, "content.js"), content);
    return dist;
  }
  const sync = checkout => spawnSync("bash", [path.join(checkout, "scripts/sync-dist-to-main.sh")], {
    // Resolution must follow the script's checkout, not the caller's directory.
    cwd: root, encoding: "utf8"
  });
  return { primary, linked, build, sync, git };
}

test("sync replaces only the primary extension, including equal-size and timestamp changes", t => {
  const { primary, linked, build, sync, git } = fixture(t);
  const target = build(primary, "old");
  const source = build(linked, "new");
  const timestamp = new Date("2025-01-01T00:00:00Z");
  for (const dist of [source, target]) fs.utimesSync(path.join(dist, "content.js"), timestamp, timestamp);
  fs.writeFileSync(path.join(target, "obsolete.js"), "obsolete");
  fs.writeFileSync(path.join(primary, "dist/other-artifact.txt"), "keep");
  fs.writeFileSync(path.join(primary, "source.txt"), "uncommitted primary work");
  const before = git("status", "--porcelain").toString();
  const result = sync(linked);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(target, "content.js"), "utf8"), "new");
  assert.equal(fs.existsSync(path.join(target, "obsolete.js")), false);
  assert.equal(fs.readFileSync(path.join(primary, "dist/other-artifact.txt"), "utf8"), "keep");
  assert.equal(fs.readFileSync(path.join(primary, "source.txt"), "utf8"), "uncommitted primary work");
  assert.equal(git("status", "--porcelain").toString(), before);
  assert.equal(git("branch", "--show-current").toString().trim(), "main");
  assert.equal(sync(linked).status, 0);
});

test("sync from the primary checkout succeeds without copying onto itself", t => {
  const { primary, build, sync } = fixture(t);
  const target = build(primary, "current");
  const result = sync(primary);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Already built in the primary checkout/);
  assert.equal(fs.readFileSync(path.join(target, "content.js"), "utf8"), "current");
});

test("missing build fails before changing the primary extension", t => {
  const { primary, linked, build, sync } = fixture(t);
  const target = build(primary, "keep");
  const result = sync(linked);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Extension build is missing/);
  assert.equal(fs.readFileSync(path.join(target, "content.js"), "utf8"), "keep");
});

test("sync refuses a symlink that redirects the destination", t => {
  const { primary, linked, build, sync } = fixture(t);
  build(linked, "new");
  const outside = path.join(primary, "unrelated");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
  fs.mkdirSync(path.join(primary, "dist"));
  fs.symlinkSync(outside, path.join(primary, extensionPath), "dir");
  const result = sync(linked);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symlinked destination/);
  assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "keep");
});
