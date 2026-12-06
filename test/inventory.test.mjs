import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { create } from "tar";
import { collectFilesystem } from "../dist/inventory/filesystem.js";
import { collectGitIndex, collectGitTree } from "../dist/inventory/git.js";
import { collectArtifact } from "../dist/inventory/artifact.js";
import { ScanBudget } from "../dist/scan/budget.js";
import { buildExposureMatrix } from "../dist/analysis/exposure.js";

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function repository(t) {
  const dir = await fixture(t);
  git(dir, "init", "-q", "--initial-branch=main");
  git(dir, "config", "user.name", "Reposer fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "core.autocrlf", "false");
  return dir;
}

async function text(inv, name) {
  const r = await inv.reader.read(name);
  assert.equal(r.status, "read");
  return Buffer.from(r.data).toString("utf8");
}

test("local build outputs are inventoried and policy exclusions disclosed", async t => {
  const dir = await fixture(t);
  for (const name of ["dist", "build", "node_modules", ".git"]) {
    await mkdir(path.join(dir, name));
    await writeFile(path.join(dir, name, "fixture.txt"), name);
  }
  const inv = await collectFilesystem(dir);
  assert.deepEqual(inv.entries.map(e => e.path).sort(), ["build/fixture.txt", "dist/fixture.txt"]);
  assert.deepEqual(inv.skippedByPolicy.map(e => e.path).sort(), [".git", "node_modules"]);
  assert.equal(inv.skippedUnintentionally.length, 0);
  assert.equal(await text(inv, "dist/fixture.txt"), "dist");
});

test("snapshot bytes and digests do not change when the original file changes", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "a.txt"), "before");
  const inv = await collectFilesystem(dir);
  assert.equal(inv.entries[0].contentHash.length, 64);
  const first = await inv.reader.read("a.txt");
  first.data.fill(0);
  await writeFile(path.join(dir, "a.txt"), "after");
  assert.equal(await text(inv, "a.txt"), "before");
});

test("oversized files stay present and are not read", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "large.txt"), "12345");
  const inv = await collectFilesystem(dir, new ScanBudget({ maxFileBytes: 4 }));
  assert.equal(inv.entries[0].size, 5);
  assert.equal(inv.entries[0].contentHash, undefined);
  assert.equal(inv.skippedUnintentionally.length, 0);
  assert.equal((await inv.reader.read("large.txt")).status, "unavailable");
});

test("content budget is shared across inventory surfaces", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "a.txt"), "1234");
  const budget = new ScanBudget({ maxContentBytes: 4 });
  const a = await collectFilesystem(dir, budget);
  const b = await collectFilesystem(dir, budget);
  assert.equal(await text(a, "a.txt"), "1234");
  assert.equal((await b.reader.read("a.txt")).status, "unavailable");
  assert.equal(budget.usage.contentBytes, 4);
});

test("entry budget preserves known entries and reports incomplete enumeration", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "a.txt"), "a");
  await writeFile(path.join(dir, "b.txt"), "b");
  const inv = await collectFilesystem(dir, new ScanBudget({ maxEntries: 1 }));
  assert.equal(inv.entries.length, 1);
  assert.equal(inv.skippedUnintentionally.some(e => e.scope === "surface"), true);
});

test("symbolic links are listed but their target is not read", async t => {
  const dir = await fixture(t);
  const outside = await fixture(t);
  await writeFile(path.join(outside, "outside.txt"), "outside");
  try {
    await symlink(path.join(outside, "outside.txt"), path.join(dir, "link.txt"), "file");
  } catch (e) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(e.code)) {
      t.skip("Symlink creation unavailable on this host");
      return;
    }
    throw e;
  }
  const inv = await collectFilesystem(dir);
  assert.deepEqual(inv.entries.map(e => [e.path, e.kind]), [["link.txt", "symlink"]]);
  assert.equal((await inv.reader.read("link.txt")).status, "policy-skip");
});

test("valid empty Git repository has an empty committed snapshot and index", async t => {
  const dir = await repository(t);
  for (const inv of [await collectGitTree(dir), await collectGitIndex(dir)]) {
    assert.equal(inv.unavailableReason, undefined);
    assert.deepEqual(inv.entries, []);
    assert.deepEqual(inv.skippedUnintentionally, []);
  }
});

test("Git index and HEAD are separate byte snapshots including Unicode paths", async t => {
  const dir = await repository(t);
  const name = "тест file.txt";
  await writeFile(path.join(dir, name), "committed");
  git(dir, "add", "--", name);
  git(dir, "commit", "-qm", "fixture");
  await writeFile(path.join(dir, name), "staged");
  git(dir, "add", "--", name);
  await writeFile(path.join(dir, name), "local");
  const budget = new ScanBudget();
  const local = await collectFilesystem(dir, budget);
  const staged = await collectGitIndex(dir, budget);
  const committed = await collectGitTree(dir, budget);
  assert.equal(await text(local, name), "local");
  assert.equal(await text(staged, name), "staged");
  assert.equal(await text(committed, name), "committed");
  for (const inv of [local, staged, committed]) {
    assert.deepEqual(inv.skippedUnintentionally, []);
    assert.equal(inv.entries[0].path, name);
  }
  const row = buildExposureMatrix([local, staged, committed], ["local", "staged", "committed"]).rows[0];
  assert.equal(row.comparisons.length, 3);
  assert.equal(row.comparisons.every(c => c.relation === "different"), true);
});

test("Git content limit preserves inventory and unknown digest", async t => {
  const dir = await repository(t);
  await writeFile(path.join(dir, "a.txt"), "12345");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "fixture");
  for (const collect of [collectGitIndex, collectGitTree]) {
    const inv = await collect(dir, new ScanBudget({ maxFileBytes: 4 }));
    assert.equal(inv.entries[0].path, "a.txt");
    assert.equal(inv.entries[0].contentHash, undefined);
    assert.equal((await inv.reader.read("a.txt")).status, "unavailable");
  }
});

test("Git collectors reject subdirectories and non-repository targets", async t => {
  const dir = await repository(t);
  const outside = await fixture(t);
  await mkdir(path.join(dir, "nested"));
  for (const collect of [collectGitIndex, collectGitTree]) {
    assert.ok((await collect(path.join(dir, "nested"))).unavailableReason);
    assert.ok((await collect(outside)).unavailableReason);
  }
});

async function archiveFixture(t, files = ["package/a.txt"], gzip = false) {
  const dir = await fixture(t);
  await mkdir(path.join(dir, "package"));
  await writeFile(path.join(dir, "package", "a.txt"), "archive fixture");
  await writeFile(path.join(dir, "plain.txt"), "raw fixture");
  const file = path.join(dir, gzip ? "fixture.tgz" : "fixture.tar");
  await create({ file, cwd: dir, gzip }, files);
  return file;
}

test("npm tar and tgz archives expose identical byte digests", async t => {
  const plain = await collectArtifact(await archiveFixture(t));
  const gzip = await collectArtifact(await archiveFixture(t, ["package/a.txt"], true));
  for (const inv of [plain, gzip]) {
    assert.equal(inv.unavailableReason, undefined);
    assert.deepEqual(inv.entries.map(e => e.path), ["a.txt"]);
    assert.equal(await text(inv, "a.txt"), "archive fixture");
  }
  assert.equal(plain.entries[0].contentHash, gzip.entries[0].contentHash);
});

test("raw archives require explicit layout", async t => {
  const file = await archiveFixture(t, ["plain.txt"]);
  assert.ok((await collectArtifact(file)).unavailableReason);
  const inv = await collectArtifact(file, new ScanBudget(), "raw");
  assert.equal(await text(inv, "plain.txt"), "raw fixture");
});

test("oversized archive content is listed without reading bytes", async t => {
  const file = await archiveFixture(t);
  const inv = await collectArtifact(file, new ScanBudget({ maxFileBytes: 4 }));
  assert.equal(inv.unavailableReason, undefined);
  assert.deepEqual(inv.entries.map(e => e.path), ["a.txt"]);
  assert.equal((await inv.reader.read("a.txt")).status, "unavailable");
});

test("archive input and expanded-size limits fail closed", async t => {
  const file = await archiveFixture(t, ["package/a.txt"], true);
  assert.ok((await collectArtifact(file, new ScanBudget({ maxArchiveBytes: 16 }))).unavailableReason);
  assert.ok((await collectArtifact(file, new ScanBudget({ maxExpandedArchiveBytes: 512 }))).unavailableReason);
});

test("malformed and truncated archive inputs are unavailable", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "bad.tar");
  await writeFile(file, "not an archive");
  assert.ok((await collectArtifact(file)).unavailableReason);
  const valid = await readFile(await archiveFixture(t));
  await writeFile(file, valid.subarray(0, 512));
  assert.ok((await collectArtifact(file)).unavailableReason);
});

test("duplicate archive paths are rejected rather than overwritten", async t => {
  const file = await archiveFixture(t, ["package/a.txt", "package/a.txt"]);
  const inv = await collectArtifact(file);
  assert.ok(inv.unavailableReason);
  assert.equal(inv.entries.length, 0);
});

test("nonzero trailing archive data is rejected", async t => {
  const file = await archiveFixture(t);
  const valid = await readFile(file);
  const trailing = Buffer.alloc(512, 1);
  await writeFile(file, Buffer.concat([valid, trailing]));
  assert.ok((await collectArtifact(file)).unavailableReason);
});

test("empty tar is a complete empty inventory", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "empty.tgz");
  await writeFile(file, gzipSync(Buffer.alloc(1024)));
  const inv = await collectArtifact(file);
  assert.equal(inv.unavailableReason, undefined);
  assert.deepEqual(inv.entries, []);
});

test("invalid or raised resource caps are rejected", () => {
  assert.throws(() => new ScanBudget({ maxEntries: 0 }));
  assert.throws(() => new ScanBudget({ maxFileBytes: Number.MAX_SAFE_INTEGER }));
});

test("batch Git reads preserve byte framing and bound the number of subprocesses", async t => {
  const dir = await repository(t);
  const files = new Map();
  for (let i = 0; i < 140; i++) {
    const name = "fixture-" + i + ".bin";
    const bytes = i === 0 ? Buffer.alloc(0) : Buffer.from([i, 0, 10, 13, 255, 10]);
    files.set(name, bytes);
    await writeFile(path.join(dir, name), bytes);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "batch fixture");
  for (const collect of [collectGitIndex, collectGitTree]) {
    const budget = new ScanBudget();
    const inv = await collect(dir, budget);
    assert.equal(inv.unavailableReason, undefined);
    assert.deepEqual(inv.skippedUnintentionally, []);
    assert.equal(inv.entries.length, files.size);
    for (const [name, expected] of files) {
      const result = await inv.reader.read(name);
      assert.equal(result.status, "read");
      assert.deepEqual(Buffer.from(result.data), expected);
    }
    assert.ok(budget.usage.gitCommands <= 8, "Unexpected per-file Git subprocesses");
  }
});

test("Git batches split at the output limit without losing file contents", async t => {
  const dir = await repository(t);
  const data = Buffer.alloc(3000, 65);
  for (let i = 0; i < 8; i++) await writeFile(path.join(dir, "file-" + i), data);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "output limit fixture");
  const budget = new ScanBudget({ maxGitOutputBytes: 4096 });
  const inv = await collectGitIndex(dir, budget);
  assert.equal(inv.entries.length, 8);
  for (const entry of inv.entries) {
    const result = await inv.reader.read(entry.path);
    assert.equal(result.status, "read");
    assert.deepEqual(Buffer.from(result.data), data);
  }
});

test("Git batch content budget is still enforced per inventory entry", async t => {
  const dir = await repository(t);
  await writeFile(path.join(dir, "a.txt"), "1234");
  await writeFile(path.join(dir, "b.txt"), "1234");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "content limit fixture");
  const budget = new ScanBudget({ maxContentBytes: 4 });
  const inv = await collectGitIndex(dir, budget);
  assert.equal(inv.entries.length, 2);
  const reads = await Promise.all(inv.entries.map(e => inv.reader.read(e.path)));
  assert.equal(reads.filter(r => r.status === "read").length, 1);
  assert.equal(reads.filter(r => r.status === "unavailable").length, 1);
  assert.equal(budget.usage.contentBytes, 4);
});
