# Reposer

Local-first exposure boundary analysis for repositories and release artifacts.

Reposer is designed to distinguish files and content in the working directory,
Git index, committed snapshot and a supplied release archive. Missing evidence
must never be reported as confirmed absence or a completed security check.

## Development status

Phase A: report contract, planned-check accounting, exposure matrix and exit
code policy. The collectors, scanning rules and CLI are not implemented in
this phase. This is not yet a usable security scanner. Publication is disabled.

## Development

Node.js 22 or newer and npm are required.

```sh
npm install --ignore-scripts
npm run check
```

See [the scan contract](docs/SCAN_CONTRACT.md).

## License

MIT.
