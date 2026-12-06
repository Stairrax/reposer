#!/usr/bin/env node
import { parseArgs } from "node:util";
import { writeFile } from "node:fs/promises";
import { runScan, InvocationError } from "./scanner.js";
import { renderTerminal } from "./reports/terminal.js";
import { MAX_REPORT_BYTES, ReportLimitError } from "./reports/bounded.js";
import { renderJson } from "./reports/json.js";
import { resolveExitCode } from "./scan/exit-code.js";
import { SURFACES, RISK_ORDER, type Surface, type RiskLevel } from "./types.js";
import type { ArchiveLayout } from "./inventory/artifact.js";

const usage = `reposer scan [directory] [options]

  --surface <name>       local | staged | committed | artifact (repeatable)
  --artifact <path>      Existing tar or tgz archive (automatically included)
  --artifact-layout      npm | raw (default npm)
  --format <format>      terminal | json (default terminal)
  --fail-on <risk>       info | low | medium | high | critical (default high)
  --out <file>           Create a new report file; never overwrite
  -h, --help
`;

async function main(args: string[]): Promise<number> {
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    process.stdout.write(usage);
    return 0;
  }
  if (args[0] !== "scan") throw new InvocationError("Expected the scan command");
  let parsed;
  try {
    parsed = parseArgs({ args: args.slice(1), allowPositionals: true, strict: true, options: {
      surface: { type: "string", multiple: true },
      artifact: { type: "string" },
      "artifact-layout": { type: "string" },
      format: { type: "string", default: "terminal" },
      "fail-on": { type: "string", default: "high" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    } });
  } catch { throw new InvocationError("Invalid command arguments"); }

  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(usage);
    return 0;
  }
  if (positionals.length > 1) throw new InvocationError("Expected at most one target");
  if (values.surface?.some(s => !SURFACES.includes(s as Surface))) throw new InvocationError("Invalid surface");
  if (!Object.hasOwn(RISK_ORDER, values["fail-on"])) throw new InvocationError("Invalid risk threshold");
  if (values.format !== "terminal" && values.format !== "json") throw new InvocationError("Invalid report format");
  if (values["artifact-layout"] !== undefined && !["npm", "raw"].includes(values["artifact-layout"])) {
    throw new InvocationError("Invalid artifact layout");
  }

  const report = await runScan({
    target: positionals[0] ?? ".",
    failOn: values["fail-on"] as RiskLevel,
    ...(values.surface === undefined ? {} : { surfaces: values.surface as Surface[] }),
    ...(values.artifact === undefined ? {} : { artifact: values.artifact }),
    ...(values["artifact-layout"] === undefined ? {} : { artifactLayout: values["artifact-layout"] as ArchiveLayout }),
  });

  for (const warning of report.warnings) process.stderr.write("reposer: " + warning + "\n");
  const rendered = (values.format === "json" ? renderJson(report, MAX_REPORT_BYTES - 1) : renderTerminal(report, MAX_REPORT_BYTES - 1)) + "\n";
  if (values.out !== undefined) {
    try { await writeFile(values.out, rendered, { flag: "wx", mode: 0o600 }); }
    catch { throw new InvocationError("Report output could not be created"); }
  } else process.stdout.write(rendered);
  return resolveExitCode(report.outcome);
}

main(process.argv.slice(2)).then(
  code => { process.exitCode = code; },
  error => {
    process.stderr.write("reposer: " + (error instanceof InvocationError || error instanceof ReportLimitError ? error.message : "Internal tool failure") + "\n");
    process.exitCode = 3;
  },
);
