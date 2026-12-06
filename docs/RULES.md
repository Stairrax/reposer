# Initial rule scope

The initial scan is entirely local. Secret rules use a small set of format
heuristics on regular, valid UTF-8 text without NUL bytes. Binary and other
encodings and non-regular entries are disclosed policy exclusions. No attempt
is made to validate credentials, decode arbitrary embedded formats or claim
that every secret is detectable. Matching values and their hashes are never
written to reports. Names, file paths and locations are retained, so reports
can still contain sensitive metadata.

A standalone or incomplete private-key marker (SEC-005) is medium risk;
matching boundaries enclosing a plausible base64 body (SEC-002) are a
critical candidate, not proof of a usable key. The bounded block heuristic
supports legacy encrypted PEM headers with a plausible body and matching
footer, but may classify other unusual or incomplete formats as marker-only. Test directories
are not exempted. No key material or matching value is emitted.

SEC-003 requires a credential-like ending in names separated by underscores
or hyphens, including the compound endings api_key and secret_access_key,
and an optional trailing value component. It accepts quoted JSON-style names,
quoted values, and simple line-oriented unquoted assignments. The recognized
name endings include passphrase. For Dockerfile and common Dockerfile filename
variants, single-line unquoted ENV name=value assignments are also inspected.
This is not a Dockerfile parser: multiple unquoted assignments, continuations,
legacy ENV name value syntax and variable expansion are not interpreted.
Metadata names
are no longer candidates solely because a credential-like word occurs within
them. This does not establish that the associated values are safe; other rules
remain independent. Password hashes and reset URLs may be sensitive but are
not generally detected by this assignment heuristic. Values may contain common token punctuation. These are
bounded format candidates, not a parser for every configuration language or
proof of secret validity. Benign long strings can still be flagged; fixtures
and placeholders are not silently exempted.

Filename rules treat local sensitive names as informational, and candidate
distribution-surface names as medium risk. Common .env templates do not trigger
the filename rule but still undergo the text rule. Name matches and token-like
matches are candidates to inspect, not proof of compromise.

The configuration rule checks only package.json at the root of each surface.
It distinguishes absent, inaccessible and malformed manifests. It warns on
missing or obviously broad files allowlists. It does not reimplement npm's
packaging rules, run lifecycle scripts, or infer actual archive contents.
Inspect a separately prepared archive to establish its observed inventory.

A shared budget caps findings at 10,000. If an applicable check cannot complete,
its status is partial or error, and observed findings are retained. The complete
flag describes the declared scope, including policy exclusions, not the
absence of every possible vulnerability. Unexpected tool failures take exit 3;
otherwise findings at the threshold take 1, incomplete checks take 2, and
complete checks below the threshold take 0.
