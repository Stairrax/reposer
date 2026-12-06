# Inventory milestone (development)

Collectors preserve known entries separately from content access. Regular files
are snapshotted within a shared ScanBudget and compared using SHA-256 of their
bytes, not Git object IDs. Snapshot readers return copies. Unreadable/oversized
content remains a known entry with an unavailable read result. File names and
hashes are not sent to any external service. No repository code, npm scripts,
or archive extraction is executed.

Default caps: 2 MiB per scanned file; 64 MiB cumulative reserved content per scan;
50,000 inventory records across all requested surfaces (including directory work,
policy-excluded records and repeated paths); 120 s cooperative scan
deadline; 16 MiB per Git command; 30 s per Git invocation; 16 MiB input archive
and 64 MiB expanded archive. Overrides may reduce caps, not increase them.
Failed reads may consume reserved budget. The content and finding caps are
also shared across surfaces; duplicate bytes are charged separately. Committed,
staged and artifact are processed before local. This is a fixed priority,
not a reservation of capacity per surface. Once the rules for a surface finish,
the integrated scanner retains inventory evidence but no longer needs its
snapshot reader. Memory reclamation depends on the runtime. These are input/work limits, not
a hard RSS limit or a guarantee of interrupting blocked OS filesystem calls.

Local scans include dist and build. Git metadata and installed dependency
directories are explicitly excluded. Links and special entries are listed
but not followed or read. Depth is limited to 64. File identity, size, and
canonical path are rechecked around bounded reads. Node has no portable
directory-handle-relative no-follow API: this is intended for a stable
checkout, not a filesystem under adversarial concurrent mutation. Use an
isolated read-only snapshot for hostile inputs.

Git scans require the actual repository root, not an arbitrary subdirectory.
The index and HEAD are separate snapshots. Commands do not invoke a shell;
inherited Git environment overrides and automatic remote fetching are
disabled, and the filesystem-monitor hook is disabled. A trusted installed
Git and local repository metadata are assumed. Git ownership checks remain
active; a checkout rejected by Git is unavailable, rather than automatically
trusted. Global safe.directory exceptions are not imported. Unborn HEAD is an empty
committed snapshot. NUL-delimited paths preserve UTF-8 whitespace and
non-ASCII names. Merge conflicts and unsupported records are disclosed. Validly framed records
with unrepresentable names are distinguished from malformed records. Such names
cannot establish presence of supported paths; other valid paths retain their
presence evidence. The inventory is still incomplete.
Submodules and links are not traversed. Git commands have bounded output and time. Object metadata and raw blob
contents are read in finite batches (at most 128 objects, with a separate
output budget); response identity, type, lengths and binary framing are
checked before accepting bytes. There is no per-file process fallback.

Archives use tar 8.1.3's entry iterator in strict mode, never extraction.
Only plain tar and gzip-compressed tar are supported. The default npm layout
requires the package/ prefix; raw layout must be selected explicitly by the
caller. Raw root directory entries and repeated leading ./ prefixes are
accepted; contiguous regular-file entries are read within the same limits.
Ambiguous names, duplicate normalized paths, incompatible entry
hierarchies, malformed input, and nonzero trailing bytes invalidate the
archive. Oversized regular entries remain listed, but their contents are
unavailable. Non-regular entries are not followed. No claims are made about
how every other archive consumer interprets an archive. Archive parsing,
memory behavior and filesystem race resistance require further review before
release.

The initial CLI and rules are available in the development preview. They are
limited to the explicitly documented checks; no full security audit is claimed.
