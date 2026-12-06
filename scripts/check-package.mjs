import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runScan } from "../dist/scanner.js";
import { resolveExitCode } from "../dist/scan/exit-code.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const npmPath = process.env.npm_execpath;
if (!npmPath) throw new Error("Run through npm run check:package");

function npm(cwd, ...args) {
  return execFileSync(process.execPath, [npmPath, ...args], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000,
  });
}

const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-pack-")));
try {
  const packed = JSON.parse(npm(root, "pack", "--ignore-scripts", "--json", "--pack-destination", dir));
  assert.equal(packed.length, 1);
  const info = packed[0];
  const archive = path.join(dir, path.basename(info.filename));
  const names = info.files.map(f => f.path).sort();
  for (const required of ["package.json", "README.md", "LICENSE", "dist/cli.js", "dist/scanner.js"]) {
    assert.ok(names.includes(required), "Missing packaged file: " + required);
  }
  assert.ok(names.every(name => ["package.json", "README.md", "LICENSE"].includes(name) || name.startsWith("dist/")));
  const report = await runScan({ target: root, surfaces: ["artifact"], artifact: archive });
  assert.equal(report.outcome.complete, true);
  assert.equal(resolveExitCode(report.outcome), 0);
  assert.deepEqual(report.exposure.rows.map(row => row.path).sort(), names);
  assert.ok(report.exposure.rows.every(row => row.present.artifact === "present"));
  assert.equal(report.checks.length, 3);

  const installDir = path.join(dir, "consumer");
  await mkdir(installDir);
  await mkdir(path.join(installDir, "fixture"));
  await writeFile(path.join(installDir, "fixture", "example.txt"), "Synthetic smoke test\n");
  await writeFile(path.join(installDir, "package.json"), JSON.stringify({
    name: "reposer-smoke-consumer", private: true, version: "1.0.0",
    scripts: { smoke: "reposer scan fixture --surface local --format json" },
  }));
  npm(installDir, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", "--prefer-offline", archive);
  const manifest = JSON.parse(await readFile(path.join(installDir, "node_modules", "@stairrax", "reposer", "package.json"), "utf8"));
  assert.equal(manifest.private, true);
  assert.equal(manifest.version, info.version);
  const installed = JSON.parse(npm(installDir, "run", "--silent", "smoke"));
  assert.equal(installed.toolVersion, manifest.version);
  assert.equal(installed.outcome.complete, true);
  assert.equal(installed.outcome.hasFindings, false);
  assert.equal(installed.metrics.collectors.local.entries, 1);
  assert.equal(resolveExitCode(installed.outcome), 0);
  console.log("PACKAGE_RESULT " + JSON.stringify({
    platform: process.platform, node: process.version, name: manifest.name,
    version: manifest.version, private: manifest.private, files: names.length,
    packedBytes: info.size, unpackedBytes: info.unpackedSize,
    archiveComplete: report.outcome.complete, archiveFindings: report.summary.findings,
    archiveMatchesNpmManifest: true, installedBinPassed: true,
  }));
} finally {
  await rm(dir, { recursive: true, force: true });
}
