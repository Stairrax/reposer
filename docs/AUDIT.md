# Independent audit follow-up

Baseline: 5a18e91dab273ae8e6a9122e83d4f541ecfbafc0. The independent
report identified four high-priority observations and additional medium,
low-priority and unverified issues. This document records the engineering
decisions, not a claim that the tool is ready for security-critical use.

| IDs | Resolution |
| --- | --- |
| H1, M1 | Canonical surface order; fixed processing priority; observed budget use and restrictions; unknown threshold assessment when incomplete. Global caps and charging excluded directory work are intentional. Earlier surfaces can still exhaust shared resources. |
| H2-H4, M2 | Broader assignment syntax and legacy encrypted PEM candidates; synthetic regressions and separate audit evaluation. Not credential validation or comprehensive detection. |
| M3-M4 | Unrepresentable names separated from malformed or incomplete enumeration. Supported path evidence remains available; overall scan is incomplete. |
| M5-M6, L6 | Raw root directories, repeated dot prefixes and contiguous regular files supported. |
| M7, A4 | Bounded compact report output, bounded rule skip detail with exact counts, release of snapshot reader references, actual report rendering benchmark. No hard RSS guarantee. |
| M8, A2 | Git target lstat checks; symlink/junction regression including Windows. Other reparse point behavior is not guaranteed. |
| M9-M11, L1 | Clear terminal omission messages, validated budget keys, structured version error, invisible character escaping. |
| L2-L5 | Unused wrappers and field removed, action commits pinned, Dependabot configured, unused-code checks enabled. |
| L7 | Gzip magic detection remains intentional. Ambiguous or invalid input is rejected rather than retried under another interpretation. A raw header beginning with the gzip magic is outside the supported UTF-8 path namespace. |
| L8-L9 | Additional filename conventions and broad root glob patterns. A glob matching one extension is not necessarily a whole-package allowlist. No claim of exhaustive pattern coverage. |
| L10 | Keep identity checks and content digests; do not trade safety or snapshot evidence for speculative speed. Exclusion matching uses indexed paths. |
| A1 | Keep Git ownership protection. Cross-UID ownership rejection is reported as unavailable. No bypass and no dedicated cross-UID integration test yet. |
| A3 | Preserve unrelated blobs when exact missing records occur; malformed framing still rejects the batch. Synthetic framing regression, not a real partial-clone network test. |

Additional tests cover archive path ambiguity, links, long names, Git modes,
unresolved index stages, detached HEAD, Git environment isolation, resource
caps, terminal omissions, CLI output permissions, and invalid contract
inputs. Remaining test work includes exhaustive failure injection, sustained
memory profiling, fuzzing, adversarial concurrent mutation, and broader
platform-specific filesystem cases. The project remains a private npm
development preview. No scan of Git history or dependency/workflow security
is implied, and no credentials are validated or exported.

## Second audit follow-up

R1: restrict SEC-003 to credential-like name endings, retaining the recognized
compound endings and optional value suffix. Add paired quoted and unquoted
synthetic regressions for metadata and credential-like names. This is a
narrower heuristic, not evidence that omitted values are harmless. Original
evaluation datasets remain unchanged. R2 remains a documented design choice;
R3 adds a filename-scoped check for simple unquoted Dockerfile ENV assignments.
R4 recognizes passphrase endings with the same metadata precision policy.
Both are covered by a separate synthetic regression dataset. Full Dockerfile
parsing and multiline or expanded values remain outside this heuristic.
R5 adds seeded framing regressions, explicit local failure scenarios, and
independent 500-scan memory profiles. Git header decoding now preserves high
bits rather than masking them during validation. POSIX command timeout tests
use a controlled local fixture. Cross-UID ownership, further platform-specific
failure injection and exhaustive fuzzing remain backlog. R6 needs no code change.
