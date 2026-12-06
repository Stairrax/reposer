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
