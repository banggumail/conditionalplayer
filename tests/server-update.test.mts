import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { commandRunner, performUpdate, recoverUpdate } from "../scripts/update-engine.mjs";

const temporary = mkdtempSync(join(tmpdir(), "server-update-test-"));
let sequence = 0;
after(() => rmSync(temporary, { recursive: true, force: true }));
function fixture(protectedFile = false) {
  const root = join(temporary, String(sequence++)), remote = `${root}-remote.git`;
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
  writeFileSync(join(root, ".gitignore"), ".next/\nnode_modules/\ndata/\nuploads/\n.env.local\n.update-backup/\n");
  writeFileSync(join(root, "version.txt"), "old"); git("add", "."); git("commit", "-m", "old");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "version.txt"), "new");
  if (protectedFile) { mkdirSync(join(root, "uploads")); writeFileSync(join(root, "uploads", "한글 파일.txt"), "bad"); git("add", "-f", "uploads/한글 파일.txt"); }
  git("add", "."); git("commit", "-m", "new");
  const target = git("rev-parse", "HEAD");
  git("clone", "--bare", root, remote); git("reset", "--hard", base);
  git("remote", "add", "origin", "https://github.com/banggumail/conditionalplayer.git");
  for (const directory of [".next", "node_modules", "data", "uploads"]) mkdirSync(join(root, directory), { recursive: true });
  writeFileSync(join(root, ".next", "BUILD_ID"), "old-build"); writeFileSync(join(root, "node_modules", "marker"), "old-dependencies");
  writeFileSync(join(root, ".env.local"), "SECRET=preserved"); writeFileSync(join(root, "uploads", "video.mp4"), "original-media");
  const database = join(root, "data", "app.sqlite");
  const db = new DatabaseSync(database); db.exec("CREATE TABLE example(value TEXT); INSERT INTO example VALUES ('old')"); db.close();
  const execute = commandRunner(root);
  const run = async (command: string, args: string[], timeout?: number) => {
    if (command === "git" && args[0] === "fetch") return execute("git", ["fetch", "--no-tags", remote, "main"]);
    return execute(command, args, timeout);
  };
  return { root, base, target, database, git, run };
}

for (const failure of [null, "install", "build", "health"] as const) {
  test(`automatic update ${failure ? `restores the original release after ${failure} failure` : "installs a fast-forward release and retains a backup"}`, async () => {
    const f = fixture(), phases: string[] = [];
    let stops = 0, starts = 0;
    const result = await performUpdate({ root: f.root, dataDir: join(f.root, "data"), repository: "banggumail/conditionalplayer", branch: "main", baseCommit: f.base,
      stop: async () => { stops++; }, start: async () => { starts++; }, healthy: async () => failure !== "health",
      report: (phase: string) => phases.push(phase),
      run: async (command: string, args: string[], timeout?: number) => {
        if (command !== "npm") return f.run(command, args, timeout);
        if (args[0] === "ci") {
          mkdirSync(join(f.root, "node_modules")); writeFileSync(join(f.root, "node_modules", "marker"), "new-dependencies");
          if (failure === "install") throw new Error("install failed");
        } else {
          mkdirSync(join(f.root, ".next")); writeFileSync(join(f.root, ".next", "BUILD_ID"), "new-build");
          if (failure === "build") throw new Error("build failed");
          const db = new DatabaseSync(f.database); db.exec("UPDATE example SET value='new'"); db.close();
        }
        return "";
      } });
    assert.equal(result.changed, failure === null); assert.equal(result.restart, true);
    assert.equal(f.git("rev-parse", "HEAD"), failure ? f.base : f.target);
    assert.equal(readFileSync(join(f.root, ".next", "BUILD_ID"), "utf8"), failure ? "old-build" : "new-build");
    assert.equal(readFileSync(join(f.root, "node_modules", "marker"), "utf8"), failure ? "old-dependencies" : "new-dependencies");
    assert.equal(readFileSync(join(f.root, ".env.local"), "utf8"), "SECRET=preserved");
    assert.equal(readFileSync(join(f.root, "uploads", "video.mp4"), "utf8"), "original-media");
    const db = new DatabaseSync(f.database); assert.equal(db.prepare("SELECT value FROM example").get()?.value, failure ? "old" : "new"); db.close();
    assert.equal(phases.at(-1), failure ? "failed" : "completed");
    assert.ok(stops >= 1); assert.equal(starts, failure === "install" || failure === "build" ? 0 : 1);
    assert.equal(existsSync(join(f.root, ".update-backup", "active.json")), false);
  });
}

test("local edits and persistent files in an incoming commit are rejected before stopping services", async () => {
  for (const dirty of [true, false]) {
    const f = fixture(!dirty);
    if (dirty) writeFileSync(join(f.root, "version.txt"), "local edit");
    let stopped = false;
    const result = await performUpdate({ root: f.root, dataDir: join(f.root, "data"), repository: "banggumail/conditionalplayer", branch: "main", baseCommit: f.base,
      run: f.run, stop: async () => { stopped = true; }, start: async () => {}, healthy: async () => true, report: () => {} });
    assert.equal(stopped, false); assert.equal(result.changed, false); assert.equal(result.restart, false);
  }
});

test("a restart recovers a journal left by an interrupted dependency replacement", async () => {
  const f = fixture(), backup = join(f.root, ".update-backup", "current"); mkdirSync(backup, { recursive: true });
  for (const name of [".next", "node_modules"]) renameSync(join(f.root, name), join(backup, name));
  writeFileSync(join(f.root, ".update-backup", "active.json"), JSON.stringify({ commit: f.base, database: f.database, committed: false }));
  f.git("merge", "--ff-only", f.target); mkdirSync(join(f.root, "node_modules"));
  assert.equal(await recoverUpdate(f.root, f.run), true);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(readFileSync(join(f.root, "node_modules", "marker"), "utf8"), "old-dependencies");
  assert.equal(await recoverUpdate(f.root, f.run), false);
});

test("recovery after a committed update keeps the new release and its last backup", async () => {
  const f = fixture(), previous = join(f.root, ".update-backup", "previous");
  mkdirSync(previous, { recursive: true }); writeFileSync(join(previous, "marker"), "retained-backup");
  f.git("merge", "--ff-only", f.target);
  writeFileSync(join(f.root, ".update-backup", "active.json"), JSON.stringify({ commit: f.base, database: f.database, committed: true }));
  assert.equal(await recoverUpdate(f.root, f.run), "completed");
  assert.equal(f.git("rev-parse", "HEAD"), f.target);
  assert.equal(readFileSync(join(previous, "marker"), "utf8"), "retained-backup");
});
