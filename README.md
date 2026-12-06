# Reposer

Local-first exposure boundary analysis for repositories and release artifacts.

Reposer distinguishes files and content in the working directory, Git index,
committed snapshot and a supplied release archive. Missing evidence must never
be reported as confirmed absence or a completed security check.

## Development status

Phase A: report contract, planned-check accounting, exposure matrix and exit
code policy. Phase B: bounded local, Git and tar/tgz inventory collectors.
The rules and CLI are not wired up yet. This is not a usable security scanner.
Publication is disabled.

## Development

Node.js 22 or newer and npm are required.

```sh
npm install --ignore-scripts
npm run check
```

See [the scan contract](docs/SCAN_CONTRACT.md) and
[the inventory design and limits](docs/INVENTORY.md).

## License

MIT.
