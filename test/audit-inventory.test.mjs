import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { collectFilesystem } from "../dist/inventory/filesystem.js";
import { collectGitIndex, collectGitTree } from "../dist/inventory/git.js";
import { collectArtifact } from "../dist/inventory/artifact.js";
import { ScanBudget } from "../dist/scan/budget.js";
import { buildExposureMatrix } from "../dist/analysis/exposure.js";

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-audit-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, stdio: "pipe" });
}

function init(dir) {
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "core.autocrlf", "false");
}

function tarEntry(name, type, content = "") {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(data.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(32, 148, 156);
  header.write(type, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  const sum = header.reduce((a, b) => a + b, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

test("raw archives accept the root directory and repeated dot prefixes", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "fixture.tar");
  await writeFile(file, Buffer.concat([
    tarEntry("./", "5"), tarEntry("././sample.txt", "0", "synthetic"), Buffer.alloc(1024)
  ]));
  const inv = await collectArtifact(file, new ScanBudget(), "raw");
  assert.equal(inv.unavailableReason, undefined);
  assert.deepEqual(inv.entries.map(e => e.path), ["sample.txt"]);
  assert.equal(Buffer.from((await inv.reader.read("sample.txt")).data).toString(), "synthetic");
});

test("contiguous tar files are read as regular content", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "fixture.tar");
  await writeFile(file, Buffer.concat([tarEntry("sample.txt", "7", "synthetic"), Buffer.alloc(1024)]));
  const inv = await collectArtifact(file, new ScanBudget(), "raw");
  assert.equal(inv.unavailableReason, undefined);
  assert.equal(inv.entries[0].kind, "file");
  assert.equal(Buffer.from((await inv.reader.read("sample.txt")).data).toString(), "synthetic");
});

test("unsupported names remain incomplete without obscuring supported path absence", async t => {
  const dir = await fixture(t);
  const other = await fixture(t);
  init(dir);
  await writeFile(path.join(dir, "normal.txt"), "normal");
  await writeFile(path.join(dir, "invalid-\ufffd.txt"), "fixture");
  await writeFile(path.join(other, "missing.txt"), "other");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "fixture");
  const local = await collectFilesystem(dir);
  const staged = await collectGitIndex(dir);
  const committed = await collectGitTree(dir);
  const external = { ...(await collectFilesystem(other)), surface: "artifact",
    entries: [{ path: "missing.txt", surface: "artifact", kind: "file" }] };
  for (const inv of [local, staged, committed]) {
    assert.ok(inv.skippedUnintentionally.some(s => s.scope === "unrepresentable"));
    assert.deepEqual(inv.entries.map(e => e.path), ["normal.txt"]);
    const row = buildExposureMatrix([inv, external], [inv.surface, "artifact"]).rows.find(r => r.path === "missing.txt");
    assert.equal(row.present[inv.surface], "absent");
  }
});

test("direct Git collectors reject a symlink or junction target", async t => {
  const dir = await fixture(t);
  const outside = await fixture(t);
  init(dir);
  await writeFile(path.join(dir, "fixture.txt"), "synthetic");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "fixture");
  const link = path.join(outside, "link");
  try { await symlink(dir, link, process.platform === "win32" ? "junction" : "dir"); }
  catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) return t.skip("Link creation unavailable");
    throw error;
  }
  for (const collect of [collectGitIndex, collectGitTree]) {
    const inv = await collect(link);
    assert.ok(inv.unavailableReason);
    assert.equal(inv.entries.length, 0);
  }
  const local = await collectFilesystem(outside);
  assert.equal(local.entries.find(e => e.path === "link").kind, "symlink");
  assert.ok(!local.entries.some(e => e.path.startsWith("link/")));
});
