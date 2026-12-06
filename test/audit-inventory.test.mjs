import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath, symlink, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { create } from "tar";
import { collectFilesystem } from "../dist/inventory/filesystem.js";
import { collectGitIndex, collectGitTree, parseBlobs } from "../dist/inventory/git.js";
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

function tarEntry(name, type, content = "", link = "") {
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
  header.write(link, 157, 100, "utf8");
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

test("ambiguous archive names and incompatible hierarchies are rejected", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "fixture.tar");
  for (const entries of [
    [tarEntry("../outside.txt", "0", "synthetic")],
    [tarEntry("/absolute.txt", "0", "synthetic")],
    [tarEntry("back\\slash.txt", "0", "synthetic")],
    [tarEntry("file", "0", "synthetic"), tarEntry("file/child.txt", "0", "synthetic")],
    [tarEntry("file", "0", "synthetic"), tarEntry("./file", "0", "synthetic")],
  ]) {
    await writeFile(file, Buffer.concat([...entries, Buffer.alloc(1024)]));
    const inv = await collectArtifact(file, new ScanBudget(), "raw");
    assert.ok(inv.unavailableReason);
    assert.equal(inv.entries.length, 0);
  }
});

test("archive links are disclosed without following targets", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "fixture.tar");
  await writeFile(file, Buffer.concat([
    tarEntry("sample.txt", "0", "synthetic"),
    tarEntry("symbolic", "2", "", "sample.txt"),
    tarEntry("hard", "1", "", "sample.txt"),
    Buffer.alloc(1024),
  ]));
  const inv = await collectArtifact(file, new ScanBudget(), "raw");
  assert.equal(inv.unavailableReason, undefined);
  assert.equal(inv.entries.find(e => e.path === "symbolic").kind, "symlink");
  assert.equal(inv.entries.find(e => e.path === "hard").kind, "other");
  for (const name of ["symbolic", "hard"]) {
    assert.equal((await inv.reader.read(name)).status, "policy-skip");
  }
  assert.equal((await inv.reader.read("sample.txt")).status, "read");
});

test("archive long paths preserve valid name and content", async t => {
  const dir = await fixture(t);
  const name = "fixture-" + "a".repeat(130) + ".txt";
  await writeFile(path.join(dir, name), "synthetic");
  const file = path.join(dir, "fixture.tar");
  await create({ cwd: dir, file }, [name]);
  const inv = await collectArtifact(file, new ScanBudget(), "raw");
  assert.equal(inv.unavailableReason, undefined);
  assert.deepEqual(inv.entries.map(e => e.path), [name]);
  assert.equal(Buffer.from((await inv.reader.read(name)).data).toString(), "synthetic");
});

test("Git index conflicts do not invent a stage-zero snapshot", async t => {
  const dir = await fixture(t);
  init(dir);
  await writeFile(path.join(dir, "normal.txt"), "synthetic");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "fixture");
  git(dir, "checkout", "--detach", "-q");
  const oid = git(dir, "rev-parse", "HEAD:normal.txt").toString().trim();
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: dir, input: "100644 " + oid + " 1\tconflict.txt\n100644 " + oid + " 2\tconflict.txt\n100644 " + oid + " 3\tconflict.txt\n", stdio: "pipe",
  });
  const inv = await collectGitIndex(dir);
  assert.deepEqual(inv.entries.map(e => e.path), ["normal.txt"]);
  assert.ok(inv.skippedUnintentionally.some(e => e.path === "conflict.txt"));
  const tree = await collectGitTree(dir);
  assert.equal(tree.unavailableReason, undefined);
  assert.deepEqual(tree.entries.map(e => e.path), ["normal.txt"]);
});

test("Gitlink and link modes are not traversed; executable blobs are read", async t => {
  const dir = await fixture(t);
  init(dir);
  await writeFile(path.join(dir, "normal.txt"), "synthetic");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "fixture");
  const head = git(dir, "rev-parse", "HEAD").toString().trim();
  const oid = git(dir, "rev-parse", "HEAD:normal.txt").toString().trim();
  git(dir, "update-index", "--add", "--cacheinfo", "160000," + head + ",submodule");
  git(dir, "update-index", "--add", "--cacheinfo", "120000," + oid + ",link");
  git(dir, "update-index", "--add", "--cacheinfo", "100755," + oid + ",executable");
  git(dir, "commit", "-qm", "modes");
  for (const inv of [await collectGitIndex(dir), await collectGitTree(dir)]) {
    assert.equal(inv.unavailableReason, undefined);
    assert.equal(inv.entries.find(e => e.path === "submodule").kind, "other");
    assert.equal(inv.entries.find(e => e.path === "link").kind, "symlink");
    assert.equal((await inv.reader.read("executable")).status, "read");
    assert.equal((await inv.reader.read("submodule")).status, "policy-skip");
    assert.equal((await inv.reader.read("link")).status, "policy-skip");
  }
});

test("exact missing blob records retain unrelated framed blobs", () => {
  const ids = ["a", "b", "c"].map(char => char.repeat(40));
  const records = ids.map((oid, i) => ({ record: { oid, mode: "100644", path: "f" + i }, size: 3 }));
  const response = Buffer.concat([
    Buffer.from(ids[0] + " blob 3\nabc\n"),
    Buffer.from(ids[1] + " missing\n"),
    Buffer.from(ids[2] + " blob 3\nxyz\n"),
  ]);
  assert.deepEqual(parseBlobs(response, records), [Buffer.from("abc"), null, Buffer.from("xyz")]);
  assert.equal(parseBlobs(Buffer.concat([response, Buffer.from("extra")]), records), null);
  assert.equal(parseBlobs(response.subarray(0, -1), records), null);
  assert.equal(parseBlobs(Buffer.from(response.toString().replace(ids[1], ids[0])), records), null);
});

test("Git environment overrides cannot redirect the inspected repository", async t => {
  const dir = await fixture(t);
  const other = await fixture(t);
  init(dir);
  init(other);
  await writeFile(path.join(dir, "first.txt"), "synthetic");
  await writeFile(path.join(other, "second.txt"), "synthetic");
  for (const root of [dir, other]) {
    git(root, "add", ".");
    git(root, "commit", "-qm", "fixture");
  }
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawnSync(process.execPath, [cli, "scan", dir, "--surface", "committed", "--format", "json"], {
    env: { ...process.env, GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other },
    encoding: "utf8", timeout: 30_000,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout).exposure.rows.map(row => row.path), ["first.txt"]);
});

test("CLI output permissions and invalid layout requests", async t => {
  const dir = await fixture(t);
  await mkdir(path.join(dir, "input"));
  const file = path.join(dir, "report.json");
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 30_000 });
  const output = run("scan", path.join(dir, "input"), "--surface", "local", "--format", "json", "--out", file);
  assert.equal(output.status, 0, output.stderr);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(run("scan", dir, "--surface", "local", "--artifact-layout", "raw").status, 3);
  assert.equal(run("--help").status, 0);
});
