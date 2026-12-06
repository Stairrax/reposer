# Reproducible validation

Run on a trusted local checkout with Node 22+ and Git installed:

```sh
npm ci --ignore-scripts
npm run check
npm run benchmark
npm run benchmark -- --full
npm run check:package
```

All generated data lives in temporary directories, removed after each scenario.
The benchmark creates deterministic small text files in a synthetic Git
repository, commits once, and scans local, index and HEAD three times without
changing the fixture. The full profile adds 10,000 files and a local-only
50,001-file entry-budget case (expected 50,000 entries and exit 2). The default
profile uses 100 and 1,000 files. Timings are observations, not fixed speed
assertions. File creation and Git setup are outside measured scans.

The output includes each scan's wall time, internal timing, collector times,
entry counts, Git command counts, outcomes, and RSS at the end of each scan.
The process maximum RSS is cumulative across scenarios, not a per-scan peak;
neither measurement includes memory in child Git processes. Repeated scans
are not a proof of absence of memory leaks. Benchmark timings depend on
hardware, operating system, filesystem, caches and CI runner load.

The four-surface regression verifies independent presence and content
relations across local, index, HEAD and an explicitly prepared synthetic
archive. A second regression verifies shared content-budget exhaustion.

The packaging smoke test builds this project, packs it with scripts disabled,
checks its actual archive against npm's reported file list, and installs the
archive into a temporary consumer, preferring cached dependency data. npm
may contact its registry for missing dependency metadata or archives; the
Reposer scanner itself does not contact the registry. The installed npm bin shim is exercised with a harmless fixture.
No registry publication occurs, and private:true remains enabled.

CI runs the package check on Linux, Windows and macOS (Node 22), the full
benchmark on Linux and the default profile on Windows. The separate contract
matrix retains Node 22/24 across all three operating systems.

## Candidate evaluation and memory

```sh
npm run evaluate
npm run benchmark:memory
```

Dataset v1 is a small, deliberately mixed synthetic development set. Labels
describe expected review candidates, not live credentials or proven leaks.
Each case/rule pair is counted once; duplicates within a file do not inflate
scores. Micro precision, recall and false positive rate aggregate those
pairs. The negative-case alarm rate separately counts entirely negative
fixtures that produced any finding. Undefined ratios are null. The report
lists mismatches, not fixture contents. No network credential validation is
performed. These are development diagnostics, not release gates or a
representative estimate of real-world accuracy. The labels include benign
credential-shaped strings and quoted JSON property names to expose limitations.
Preserve this baseline when changing the scanner; a separate independently
labelled holdout is needed for generalization claims.

The memory profile warms up five times, then scans the same 100-file Git
fixture 100 times in one process. It checks outcome and content consistency
on every run and records RSS, heap used, external and array-buffer memory
after explicit GC every ten runs. The script retains timings and scalar
samples, not scan reports. Peak RSS is cumulative and excludes child Git
processes. Forced GC is a diagnostic technique, not normal CLI behavior.
No arbitrary memory-leak verdict is inferred from this finite test.

## Local read concurrency experiment

```sh
npm run benchmark:reads
```

Four rotating rounds compare concurrency 1, 2, 4 and 8 on the same 1,000
synthetic files. All inventories must have equal paths, sizes and byte
digests. The metadata traversal remains serial; only regular-file reads
are batched. Content reservations happen before scheduling reads, and
pending batches drain before descent, directory identity checks or return.
Existing identity checks and limits remain in place. RSS samples are
observations, not hard bounds. CLI scans retain concurrency 1 until the
experiment is evaluated. There is no new public configuration option.

The audit extension is separate from the original dataset: `npm run evaluate -- --audit`.
The original 27 labels remain unchanged. The extension adds regression cases
selected after the audit, not an independent holdout. Both use synthetic text.

The full benchmark also measures actual compact JSON and terminal byte sizes,
serialization time and process RSS after rendering, separately from scan time.
`npm run test:coverage` uses Node's built-in coverage instrumentation for dist
JavaScript. Coverage is diagnostic; no arbitrary percentage is a release gate.

The second-audit R1 regression set is evaluated separately with
`npm run evaluate -- --r1`. It uses paired quoted and unquoted synthetic
assignments. It is not an independent holdout; both earlier datasets are unchanged.

The R3/R4 regression set is evaluated separately with `npm run evaluate -- --r34`.
It covers simple Dockerfile ENV syntax, filename scoping and passphrase names,
with positive and negative synthetic examples. Previous datasets are unchanged.

## Isolated memory and failure tests

Run each mode in a separate process:

```sh
npm run benchmark:memory -- local 500
npm run benchmark:memory -- git 500
npm run benchmark:memory -- full 500
```

All modes use 100 synthetic files; Git mode scans index and HEAD. The original
default remains 100 full scans. Samples settle the event loop around two GC
calls and record active resource type counts. These counts are observations,
not proof that every resource has been released. The three extended profiles
run independently on Linux CI; Windows can be tested locally with the same
commands. No hard RSS threshold or leak verdict is inferred.

Seeded framing tests generate 256 Git batches with synthetic binary data and
24 small tar bodies, exercise valid frames and known-invalid mutations, and
identify reproducible seeds. This is a bounded regression-oriented fuzz test,
not exhaustive coverage of the tar implementation or Git protocol. Failure
tests cover unavailable Git, a deliberately slow local fixture command
(POSIX only), output caps, stale file metadata and missing files. The timeout
fixture is a process created solely by the test and is not repository code.
Cross-UID ownership rejection and hostile concurrent mutation still require
separate integration environments.
