# Scan contract (development draft)

## Scope and trust

The four surfaces are local, staged (the complete Git index), committed (one
committed snapshot, not Git history), and artifact (an explicitly supplied
archive, not a claim about a published package). Reposer does not execute
scanned code, follow symlinks, or upload source contents. Collectors and the initial CLI implement these policies within the documented input limits. See [inventory limits](INVENTORY.md).

## Completeness

The plan contains a nonempty, unique set of requested surfaces and rule groups.
Every rule group is expected exactly once per requested surface. A result for
an unavailable surface is not-checked, with a reason. Missing or duplicate
inventory/result records are internal contract errors, not successful scans.

Inventory completion requires an inventory for every requested surface, no
unavailable reason and no unintended inventory omissions. Policy exclusions
are disclosed and define the scope of the claim. Content-reading omissions
belong to individual rule coverage; a listed file can still be unreadable.

Rules have pass, fail, partial, not-applicable, not-checked and error statuses.
Only pass, fail and not-applicable indicate completion. A fully enumerated
empty scope can pass with zero files. Configuration rules may be not-applicable
when their required inputs are conclusively absent. Partial/error results
retain any findings already observed. Known input errors and resource limits
do not by themselves constitute tool errors.

Each check is identified by its rule group and surface. Coverage counts
inventory entries considered, applicable entries, completed entries and
policy/unintentional content skips. For terminal pass/fail results, completed
entries and intentional exclusions must account for all applicable entries.
Rule errors and incomplete checks include a reason.

The outcome is serialized in the report. It is built centrally from the plan,
inventories, checks and structured internal diagnostics. Complete means both
inventory and rule completion and no internal tool errors. The applied
fail-on threshold is recorded, and all findings count toward that threshold,
including findings from incomplete checks. thresholdExceeded records observed
findings only. thresholdStatus is exceeded, not-exceeded (complete within scope),
or unknown (incomplete without an observed threshold finding).

Requested surfaces are reported in canonical order. Collection and rule checks
run together per surface in fixed priority: committed, staged, artifact, local.
The shared caps remain global; earlier surfaces can consume resources needed by
later ones. Timing and concurrent mutation can still affect results. Metrics
record processing order, global budget usage and denied entry/content/finding
claims or observed deadline expiration.

## Presence and content

All four surfaces have explicit present, absent or unknown states. Missing
inventory, an incomplete inventory, or an applicable excluded path cannot
establish absence, except when the only unintended omissions are explicitly
unrepresentable names outside the supported path namespace. Those omissions
still prevent overall completeness but cannot denote a supported path. Known entries remain present even when their content was
not inspected. A policy-excluded subtree has unknown presence for unobserved
paths below it. A known symlink is an entry but its target is not read.

Content relations are same, line-endings-only, different or unknown for pairs
of present regular files. Only comparable SHA-256 digests of the actual bytes
establish byte equality. A separate digest of valid UTF-8 text without NUL
bytes, with CRLF converted to LF (and all other bytes preserved), establishes
the line-endings-only relation, which is still a byte difference;
Git object IDs are not byte digests. Entry-kind changes are separately noted.
The matrix never exports these digests. It compares a supplied archive to a
committed snapshot, not to all history or to the actual published registry.

## Findings and timing

Raw check findings remain authoritative for risk totals and exit codes.
Finding groups combine equal rule ID, risk, path and location across surfaces
for presentation; this does not assert that underlying secret values are equal.
Metrics record collector wall time and entry counts, rule and analysis wall
time, and total measured scan time (after argument normalization and before
serialization). These measurements are not hard time limits.

## Exit codes

Priority: 3 (tool/invocation error) > 1 (finding meets threshold) > 2
(incomplete scan) > 0 (complete, below threshold). Invocation errors before
a report exists are handled by the CLI. A finding is not erased by
incomplete coverage. An unexpected internal failure remains a tool error
even if other checks can continue. Expected missing Git, unreadable inputs
and timeouts are incomplete checks, not internal failures.

This contract is pre-release. No npm package or executable is published yet.

## Report resource limits

JSON output is compact and both renderers enforce a 32 MiB UTF-8 output cap
(including the CLI's final newline). Rendering over the cap fails explicitly
with exit 3 before a report is written. There is no silent truncation of
findings or exposure rows. Each rule retains at most 1,000 individual skip
details; coverage counts are complete and skippedDetailsOmitted states how
many details are not listed. Inventory exclusions remain available for
presence analysis. The output cap is not a bound on total process RSS.
