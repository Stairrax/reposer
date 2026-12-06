# Reposer

Local-first exposure boundary analysis for repositories and release artifacts.

Reposer distinguishes files and content in the working directory, Git index,
committed snapshot and a supplied release archive. Missing evidence must never
be reported as confirmed absence or a completed security check.

## Development preview

The first scanner is implemented, but not released or ready for security-critical
use. Publication is disabled. Supported rules are initial UTF-8 text heuristics,
sensitive filenames and the root npm manifest. No live credential verification,
dependency audit, workflow audit or Git history scan is performed.

Node.js 22+ is required. Git is needed for Git surfaces.

```sh
npm ci --ignore-scripts
npm run check
node dist/cli.js scan . --surface local
node dist/cli.js scan . --artifact ./package.tgz --format json
```

By default, the local directory, index and committed snapshot are requested.
Specify `--surface local` for a directory without Git. Supplied archives use the
npm package/ layout by default; use `--artifact-layout raw` for ordinary tar.
Reposer never invokes npm pack on the inspected project or extracts its archives.

Reports contain file paths and derived security findings, not matched secret
values or their hashes. File names and report paths can themselves be sensitive.
Keep reports private. JSON is compact and output is capped at 32 MiB;
oversized reports fail explicitly rather than being silently truncated. An exit code of 0 means the configured checks completed
within the documented scope and no finding met the configured threshold; it
does not certify security. See [the scan contract](docs/SCAN_CONTRACT.md),
[inventory limits](docs/INVENTORY.md) and [rule scope](docs/RULES.md).

## Validation

See [reproducible validation](docs/VALIDATION.md) for the benchmark and
installed-package smoke test. Both use temporary synthetic fixtures.

## License

MIT.
