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
