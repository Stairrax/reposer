const marker = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
const footer = ["-----END ", "PRIVATE KEY-----"].join("");
const fakeBody = Buffer.from("synthetic evaluation fixture, not a private key").toString("base64");
const block = marker + "\n" + fakeBody + "\n" + footer + "\n";
const dummyValue = "syntheticFixtureValue1234567890";

export const cases = [
  { id: "assignment", path: "settings.js", text: 'const token = "' + dummyValue + '";', expected: ["SEC-003"] },
  { id: "assignment-json", path: "settings.json", text: JSON.stringify({ token: dummyValue }), expected: ["SEC-003"] },
  { id: "assignment-placeholder", path: "settings.js", text: 'const password = "replace-with-your-own-password";', expected: [] },
  { id: "assignment-noncredential", path: "settings.js", text: 'const token = "synthetic-parser-token-type";', expected: [] },
  { id: "ordinary-text", path: "notes.txt", text: "A normal note about a password reset workflow.", expected: [] },
  { id: "short-placeholder", path: "settings.js", text: 'const password = "example";', expected: [] },
  { id: "complete-block", path: "fixture.txt", text: block, expected: ["SEC-002"] },
  { id: "complete-block-crlf", path: "fixture.txt", text: block.replaceAll("\n", "\r\n"), expected: ["SEC-002"] },
  { id: "marker", path: "fixture.txt", text: marker, expected: ["SEC-005"] },
  { id: "marker-doc", path: "guide.md", text: "Example delimiter: " + marker, expected: ["SEC-005"] },
  { id: "mismatched-footer", path: "fixture.txt", text: block.replace(footer, ["-----END RSA ", "PRIVATE KEY-----"].join("")), expected: ["SEC-005"] },
  { id: "public-marker", path: "guide.md", text: "-----BEGIN PUBLIC KEY-----", expected: [] },
  { id: "identifier-candidate", path: "fixture.txt", text: ["AKIA", "0".repeat(16)].join(""), expected: ["SEC-001"] },
  { id: "identifier-short", path: "fixture.txt", text: "AKIA", expected: [] },
  { id: "token-candidate", path: "fixture.txt", text: ["ghp", "_", "0".repeat(36)].join(""), expected: ["SEC-004"] },
  { id: "token-prefix", path: "guide.md", text: "The prefix ghp_ is documented here.", expected: [] },
  { id: "local-env", path: ".env", text: "EXAMPLE=1", expected: ["SF-002"] },
  { id: "distributed-env", path: ".env", text: "EXAMPLE=1", surface: "committed", expected: ["SF-001"] },
  { id: "artifact-env", path: ".env", text: "EXAMPLE=1", surface: "artifact", expected: ["SF-001"] },
  { id: "env-template", path: ".env.example", text: "EXAMPLE=1", expected: [] },
  { id: "template-candidate", path: ".env.example", text: 'token = "' + dummyValue + '"', expected: ["SEC-003"] },
  { id: "key-filename", path: "fixture.pem", text: "Synthetic text", expected: ["SF-002"] },
  { id: "ordinary-filename", path: "fixture.txt", text: "Synthetic text", expected: [] },
  { id: "manifest-missing-files", path: "package.json", text: '{"name":"fixture"}', expected: ["CFG-001"] },
  { id: "manifest-broad", path: "package.json", text: '{"files":["**/*"]}', expected: ["CFG-002"] },
  { id: "manifest-narrow", path: "package.json", text: '{"files":["dist"]}', expected: [] },
  { id: "manifest-empty-list", path: "package.json", text: '{"files":[]}', expected: [] },
];

export const auditCases = [
  { id: "compound-name", path: "settings.txt", text: 'DATABASE_PASSWORD = "' + dummyValue + '"', expected: ["SEC-003"] },
  { id: "unquoted-env", path: ".env.example", text: "CLIENT_SECRET=" + dummyValue, expected: ["SEC-003"] },
  { id: "unquoted-yaml", path: "fixture.yaml", text: "  access_token: " + dummyValue + " # fixture", expected: ["SEC-003"] },
  { id: "unquoted-ini", path: "fixture.ini", text: "api_key=" + dummyValue, expected: ["SEC-003"] },
  { id: "shell-export", path: "fixture.sh", text: "export CLIENT_SECRET=" + dummyValue, expected: ["SEC-003"] },
  { id: "quoted-compound-json", path: "fixture.json", text: JSON.stringify({ client_secret: dummyValue }), expected: ["SEC-003"] },
  { id: "punctuation-value", path: "fixture.txt", text: 'token = "' + dummyValue + '+/=.abc"', expected: ["SEC-003"] },
  { id: "noncredential-name", path: "fixture.txt", text: 'description = "' + dummyValue + '"', expected: [] },
  { id: "mismatched-quotes", path: "fixture.txt", text: 'token = "' + dummyValue + "'", expected: [] },
  { id: "legacy-encrypted-block", path: "fixture.txt", text: marker.replace("PRIVATE KEY", "RSA PRIVATE KEY") +
    "\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,00000000000000000000000000000000\n\n" +
    fakeBody + "\n" + footer.replace("PRIVATE KEY", "RSA PRIVATE KEY"), expected: ["SEC-002"] },
  { id: "incomplete-encrypted-block", path: "fixture.txt", text: marker + "\nProc-Type: 4,ENCRYPTED\n" + footer, expected: ["SEC-005"] },
];

const r1Names = [
  ["token_type", false],
  ["secret_name", false],
  ["api_key_id", false],
  ["password_hash", false],
  ["password_reset_url", false],
  ["AWS_SECRET_ACCESS_KEY", true],
  ["DATABASE_PASSWORD", true],
  ["client_secret", true],
  ["access_token", true],
  ["GITHUB_TOKEN", true],
  ["api_key", true],
  ["service-api-key", true],
  ["token_value", true],
  ["client_secret_value", true],
  ["ordinary_key", false],
  ["token_type_value", false],
];

export const r1Cases = r1Names.flatMap(([name, expected]) => [
  { id: "r1-quoted-" + name, path: "fixture.json",
    text: JSON.stringify({ [name]: dummyValue }), expected: expected ? ["SEC-003"] : [] },
  { id: "r1-unquoted-" + name, path: "fixture.txt",
    text: name + "=" + dummyValue, expected: expected ? ["SEC-003"] : [] },
]);

export const r34Cases = [
  { id: "r3-docker-env", path: "Dockerfile", text: "ENV CLIENT_SECRET=" + dummyValue, expected: ["SEC-003"] },
  { id: "r3-docker-variant", path: "deploy/Dockerfile.dev", text: "  env CLIENT_SECRET=" + dummyValue + "\r\n", expected: ["SEC-003"] },
  { id: "r3-docker-suffix", path: "build/test.Dockerfile", text: "ENV CLIENT_SECRET=" + dummyValue, expected: ["SEC-003"] },
  { id: "r3-docker-quoted", path: "Dockerfile", text: 'ENV CLIENT_SECRET="' + dummyValue + '"', expected: ["SEC-003"] },
  { id: "r3-docker-metadata", path: "Dockerfile", text: "ENV TOKEN_TYPE=" + dummyValue, expected: [] },
  { id: "r3-docker-ordinary", path: "Dockerfile", text: "ENV DESCRIPTION=" + dummyValue, expected: [] },
  { id: "r3-docker-reference", path: "Dockerfile", text: "ENV CLIENT_SECRET=" + "$" + "{CLIENT_SECRET}", expected: [] },
  { id: "r3-docker-short", path: "Dockerfile", text: "ENV CLIENT_SECRET=example", expected: [] },
  { id: "r3-docker-comment", path: "Dockerfile", text: "# ENV CLIENT_SECRET=" + dummyValue, expected: [] },
  { id: "r3-other-file", path: "notes.txt", text: "ENV CLIENT_SECRET=" + dummyValue, expected: [] },
  { id: "r4-passphrase", path: "fixture.txt", text: "passphrase=" + dummyValue, expected: ["SEC-003"] },
  { id: "r4-compound", path: "fixture.json", text: JSON.stringify({ fixture_passphrase: dummyValue }), expected: ["SEC-003"] },
  { id: "r4-value-suffix", path: "fixture.txt", text: "FIXTURE_PASSPHRASE_VALUE=" + dummyValue, expected: ["SEC-003"] },
  { id: "r4-metadata", path: "fixture.json", text: JSON.stringify({ passphrase_hint: dummyValue }), expected: [] },
  { id: "r4-short", path: "fixture.txt", text: "passphrase=example", expected: [] },
  { id: "r34-combined", path: "Dockerfile", text: "ENV FIXTURE_PASSPHRASE=" + dummyValue, expected: ["SEC-003"] },
];
