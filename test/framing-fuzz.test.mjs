import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { create } from "tar";
import { parseBlobs } from "../dist/inventory/git.js";
import { collectArtifact } from "../dist/inventory/artifact.js";
import { ScanBudget } from "../dist/scan/budget.js";

function random(seed) {
  let state = seed >>> 0;
  return limit => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

test("seeded Git framing round trips and rejects invalid framing", () => {
  const next = random(0x5eeda123);
  for (let iteration = 0; iteration < 256; iteration++) {
    const records = [];
    const expected = [];
    const chunks = [];
    for (let i = 0, n = 1 + next(8); i < n; i++) {
      const body = Buffer.from(Array.from({ length: next(129) }, () => next(256)));
      const oid = createHash("sha256").update(iteration + ":" + i).digest("hex").slice(0, 40);
      records.push({ record: { oid, mode: "100644", path: "fixture-" + i }, size: body.length });
      const missing = next(5) === 0;
      expected.push(missing ? null : body);
      chunks.push(Buffer.from(oid + (missing ? " missing\n" : " blob " + body.length + "\n")));
      if (!missing) chunks.push(body, Buffer.from("\n"));
    }
    const frame = Buffer.concat(chunks);
    const label = "seed 0x5eeda123 iteration " + iteration;
    assert.deepEqual(parseBlobs(frame, records), expected, label);
    assert.equal(parseBlobs(frame.subarray(0, frame.length - 1), records), null, label);
    assert.equal(parseBlobs(Buffer.concat([frame, Buffer.from([next(256)])]), records), null, label);
    const changed = Buffer.from(frame);
    changed[0] ^= 0x80;
    assert.equal(parseBlobs(changed, records), null, label);
  }
});

test("seeded archive body round trips and incomplete framing is rejected", async t => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reposer-fuzz-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const next = random(0x7a120026);
  const source = path.join(dir, "fixture.bin");
  const archive = path.join(dir, "fixture.tar");
  for (let i = 0; i < 24; i++) {
    const data = Buffer.from(Array.from({ length: next(2049) }, () => next(256)));
    await writeFile(source, data);
    await create({ cwd: dir, file: archive }, ["fixture.bin"]);
    const raw = await readFile(archive);
    for (const encoded of [raw, gzipSync(raw)]) {
      await writeFile(archive, encoded);
      const inv = await collectArtifact(archive, new ScanBudget(), "raw");
      assert.equal(inv.unavailableReason, undefined, "iteration " + i);
      assert.deepEqual(inv.entries.map(e => e.path), ["fixture.bin"]);
      const result = await inv.reader.read("fixture.bin");
      assert.equal(result.status, "read");
      assert.deepEqual(Buffer.from(result.data), data);
      assert.equal(inv.entries[0].contentHash, createHash("sha256").update(data).digest("hex"));
    }
    for (const broken of [
      raw.subarray(0, raw.length - 1),
      Buffer.concat([raw, Buffer.alloc(512, 1)]),
      gzipSync(raw).subarray(0, -4),
    ]) {
      await writeFile(archive, broken);
      const inv = await collectArtifact(archive, new ScanBudget(), "raw");
      assert.ok(inv.unavailableReason, "iteration " + i);
      assert.equal(inv.entries.length, 0);
    }
  }
});
