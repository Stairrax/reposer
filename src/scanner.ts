import { lstat, readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { groupFindings } from "./analysis/findings.js";
import { SURFACES, RISK_ORDER, type CheckResult, type ScanReport, type RiskLevel, type Surface, type SurfaceInventory, type InventoryEvidence, type ToolError } from "./types.js";
import { ScanBudget, type ScanLimits } from "./scan/budget.js";
import { buildScanPlan } from "./scan/plan.js";
import { buildExposureMatrix } from "./analysis/exposure.js";
import { buildScanOutcome } from "./analysis/coverage.js";
import { collectFilesystem } from "./inventory/filesystem.js";
import { collectGitIndex, collectGitTree } from "./inventory/git.js";
import { collectArtifact, type ArchiveLayout } from "./inventory/artifact.js";
import { emptyInventory } from "./inventory/shared.js";
import { runSecretsRule } from "./rules/secrets.js";
import { runSensitiveFilesRule } from "./rules/sensitive-files.js";
import { runConfigurationRule } from "./rules/configuration.js";

export interface ScanOptions {
  readonly target: string;
  readonly surfaces?: readonly Surface[];
  readonly artifact?: string;
  readonly artifactLayout?: ArchiveLayout;
  readonly failOn?: RiskLevel;
  readonly limits?: Partial<ScanLimits>;
}

export class InvocationError extends Error {}

const processingPriority: readonly Surface[] = ["committed", "staged", "artifact", "local"];

const rules = [
  ["secrets", runSecretsRule],
  ["sensitive-files", runSensitiveFilesRule],
  ["configuration", runConfigurationRule],
] as const;

async function validatePath(target: string, kind: "directory" | "file"): Promise<void> {
  if (typeof target !== "string" || !target || target.includes("\u0000")) throw new InvocationError("Invalid input path");
  try {
    const stat = await lstat(target);
    if (stat.isSymbolicLink() || !(kind === "directory" ? stat.isDirectory() : stat.isFile())) {
      throw new InvocationError(kind === "directory" ? "Target must be a regular directory" : "Artifact must be a regular file");
    }
  } catch (error) {
    if (error instanceof InvocationError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new InvocationError("Input path does not exist");
  }
}

async function normalize(opts: ScanOptions) {
  const requested = [...(opts.surfaces ?? ["local", "staged", "committed"] as const)];
  const failOn = opts.failOn ?? "high";
  if (requested.some(s => !SURFACES.includes(s)) || requested.length === 0) {
    throw new InvocationError("Invalid requested surfaces");
  }
  if (!Object.hasOwn(RISK_ORDER, failOn)) throw new InvocationError("Invalid risk threshold");
  const warnings: string[] = [];
  const surfaces = [...new Set(requested)];
  if (surfaces.length !== requested.length) warnings.push("Duplicate surfaces removed");
  const layout = opts.artifactLayout ?? "npm";
  if (layout !== "npm" && layout !== "raw") throw new InvocationError("Invalid artifact layout");
  if (opts.artifactLayout !== undefined && opts.artifact === undefined) {
    throw new InvocationError("Artifact layout requires an artifact");
  }
  if (surfaces.includes("artifact") && opts.artifact === undefined) {
    throw new InvocationError("Artifact surface requires an archive path");
  }
  if (opts.artifact !== undefined && !surfaces.includes("artifact")) {
    surfaces.push("artifact");
    warnings.push("Artifact surface added because an archive was supplied");
  }
  await validatePath(opts.target, "directory");
  if (opts.artifact !== undefined) await validatePath(opts.artifact, "file");
  let budget;
  try { budget = new ScanBudget(opts.limits); }
  catch { throw new InvocationError("Invalid resource limits"); }
  return { surfaces: SURFACES.filter(surface => surfaces.includes(surface)), failOn, warnings, layout, budget };
}

function skippedCheck(ruleId: string, inv: SurfaceInventory, reason: string): CheckResult {
  return {
    ruleId, surface: inv.surface, status: "not-checked", findings: [],
    reason, durationMs: 0, skipped: [],
    coverage: { filesSeen: inv.entries.length, filesApplicable: 0, filesScanned: 0,
      filesSkippedByPolicy: 0, filesSkippedUnintentionally: 0 },
  };
}

export async function runScan(opts: ScanOptions): Promise<ScanReport> {
  const { surfaces, failOn, warnings, layout, budget } = await normalize(opts);
  const startedAt = new Date().toISOString();
  const scanStart = performance.now();
  let version = "unknown";
  let versionError = false;
  try {
    const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    if (typeof manifest.version !== "string" || !manifest.version.trim()) throw new Error("Invalid version");
    version = manifest.version;
  } catch { versionError = true; }
  const plan = buildScanPlan(surfaces, rules.map(([id]) => id));
  const inventories: InventoryEvidence[] = [];
  const errors: ToolError[] = versionError ? [{ code: "TOOL_VERSION_UNAVAILABLE" }] : [];
  const checks: CheckResult[] = [];
  const collectors: Partial<Record<Surface, { durationMs: number; entries: number; gitCommands: number }>> = {};
  const processingOrder = processingPriority.filter(surface => surfaces.includes(surface));
  let rulesMs = 0;
  for (const surface of processingOrder) {
    const collectorStart = performance.now();
    const commandsBefore = budget.usage.gitCommands;
    let inv: SurfaceInventory;
    try {
      inv = surface === "local" ? await collectFilesystem(opts.target, budget) :
        surface === "staged" ? await collectGitIndex(opts.target, budget) :
        surface === "committed" ? await collectGitTree(opts.target, budget) :
        await collectArtifact(opts.artifact!, budget, layout);
    } catch {
      errors.push({ code: "COLLECTOR_FAILURE", surface });
      inv = emptyInventory(surface, "Internal collector failure");
    }
    collectors[surface] = { durationMs: performance.now() - collectorStart, entries: inv.entries.length,
      gitCommands: budget.usage.gitCommands - commandsBefore };
    const rulesStart = performance.now();
    for (const [id, rule] of rules) {
      if (inv.unavailableReason !== undefined) {
        checks.push(skippedCheck(id, inv, inv.unavailableReason));
        continue;
      }
      try {
        checks.push(await rule(inv, budget));
      } catch {
        errors.push({ code: "RULE_FAILURE", surface: inv.surface, ruleId: id });
        checks.push(skippedCheck(id, inv, "Internal rule failure"));
      }
    }
    rulesMs += performance.now() - rulesStart;
    inventories.push({ surface: inv.surface, entries: inv.entries,
      skippedByPolicy: inv.skippedByPolicy, skippedUnintentionally: inv.skippedUnintentionally,
      ...(inv.unavailableReason === undefined ? {} : { unavailableReason: inv.unavailableReason }) });
  }
  inventories.sort((a, b) => surfaces.indexOf(a.surface) - surfaces.indexOf(b.surface));
  checks.sort((a, b) => surfaces.indexOf(a.surface) - surfaces.indexOf(b.surface));
  const analysisStart = performance.now();
  const outcome = buildScanOutcome({ plan, inventories, checks, failOn, toolErrors: errors });
  const exposure = buildExposureMatrix(inventories, surfaces);
  const findingGroups = groupFindings(checks);
  const byRisk: Record<RiskLevel, number> = { info: 0, low: 0, medium: 0, high: 0, critical: 0 };
  for (const check of checks) for (const finding of check.findings) byRisk[finding.rule.risk]++;
  const inspectedSurfaces: Surface[] = [];
  const skippedSurfaces: Partial<Record<Surface, string>> = {};
  for (const inv of inventories) {
    if (inv.unavailableReason !== undefined || inv.skippedUnintentionally.length > 0) {
      skippedSurfaces[inv.surface] = inv.unavailableReason ?? "Inventory incomplete";
    } else inspectedSurfaces.push(inv.surface);
  }
  return {
    schemaVersion: 1, toolVersion: version, startedAt, finishedAt: new Date().toISOString(),
    target: opts.target, requestedSurfaces: surfaces, warnings, checks, exposure, findingGroups,
    metrics: { collectors, processingOrder, budget: { limits: budget.limits, usage: budget.usage, exhausted: budget.exhausted }, rulesMs, analysisMs: performance.now() - analysisStart, totalMs: performance.now() - scanStart },
    summary: { findings: checks.reduce((sum, check) => sum + check.findings.length, 0),
      byRisk, inspectedSurfaces, skippedSurfaces },
    outcome,
  };
}
