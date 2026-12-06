import { RISK_ORDER, type CheckResult, type ScanOutcome, type ScanPlan, type InventoryEvidence, type RiskLevel, type ToolError } from "../types.js";
import { buildScanPlan } from "../scan/plan.js";

export interface OutcomeInput {
  readonly plan: ScanPlan;
  readonly inventories: readonly InventoryEvidence[];
  readonly checks: readonly CheckResult[];
  readonly failOn: RiskLevel;
  readonly toolErrors?: readonly ToolError[];
}

const terminal = new Set(["pass", "fail", "not-applicable"]);
const incomplete = new Set(["partial", "not-checked", "error"]);

function key(surface: string, ruleId: string): string {
  return JSON.stringify([surface, ruleId]);
}

function validCoverage(check: CheckResult, inventory: InventoryEvidence): boolean {
  const c = check.coverage;
  const counts = [c.filesSeen, c.filesApplicable, c.filesScanned,
    c.filesSkippedByPolicy, c.filesSkippedUnintentionally];
  if (counts.some(n => !Number.isSafeInteger(n) || n < 0)) return false;
  if (c.filesSeen !== inventory.entries.length || c.filesApplicable > c.filesSeen) return false;
  const accounted = c.filesScanned + c.filesSkippedByPolicy + c.filesSkippedUnintentionally;
  if (accounted > c.filesApplicable) return false;
  if (terminal.has(check.status) &&
    (accounted !== c.filesApplicable || c.filesSkippedUnintentionally !== 0)) return false;
  if (check.skippedDetailsOmitted !== undefined && (!Number.isSafeInteger(check.skippedDetailsOmitted) ||
      check.skippedDetailsOmitted < 0 || (check.skipped?.length ?? 0) + check.skippedDetailsOmitted !==
      c.filesSkippedByPolicy + c.filesSkippedUnintentionally)) return false;
  if (check.status === "not-applicable" && c.filesApplicable !== 0) return false;
  if ((check.status === "pass" || check.status === "not-applicable" ||
       check.status === "not-checked") && check.findings.length !== 0) return false;
  if (check.status === "fail" && check.findings.length === 0) return false;
  if (incomplete.has(check.status) && !check.reason?.trim()) return false;
  if (inventory.unavailableReason !== undefined && check.status !== "not-checked") return false;
  return check.findings.every(f => f.surface === check.surface &&
    Object.hasOwn(RISK_ORDER, f.rule.risk));
}

export function buildScanOutcome(input: OutcomeInput): ScanOutcome {
  const { plan, inventories, checks, failOn } = input;
  const errors: ToolError[] = [...(input.toolErrors ?? [])];
  let planValid = true;
  try {
    const expected = buildScanPlan(plan.requestedSurfaces, plan.ruleIds);
    const actualKeys = plan.checks.map(c => key(c.surface, c.ruleId));
    const actual = new Set(actualKeys);
    if (actualKeys.length !== expected.checks.length ||
        actual.size !== actualKeys.length ||
        expected.checks.some(c => !actual.has(key(c.surface, c.ruleId)))) {
      planValid = false;
    }
  } catch {
    planValid = false;
  }
  if (!planValid) errors.push({ code: "INVALID_PLAN" });
  if (!Object.hasOwn(RISK_ORDER, failOn)) errors.push({ code: "INVALID_THRESHOLD" });

  const requested = new Set(plan.requestedSurfaces);
  const bySurface = new Map<string, InventoryEvidence>();
  let inventoriesValid = true;
  for (const inv of inventories) {
    if (!requested.has(inv.surface) || bySurface.has(inv.surface)) {
      errors.push({ code: "UNEXPECTED_OR_DUPLICATE_INVENTORY", surface: inv.surface });
      inventoriesValid = false;
      continue;
    }
    bySurface.set(inv.surface, inv);
    const paths = new Set<string>();
    for (const entry of inv.entries) {
      if (entry.surface !== inv.surface || paths.has(entry.path)) {
        errors.push({ code: "INVALID_INVENTORY_ENTRY", surface: inv.surface });
        inventoriesValid = false;
      }
      paths.add(entry.path);
    }
  }
  for (const surface of requested) {
    if (!bySurface.has(surface)) {
      errors.push({ code: "MISSING_INVENTORY", surface });
      inventoriesValid = false;
    }
  }
  const surfacesInspected = planValid && inventoriesValid &&
    plan.requestedSurfaces.every(surface => {
      const inv = bySurface.get(surface);
      return inv !== undefined && inv.unavailableReason === undefined &&
        inv.skippedUnintentionally.length === 0;
    });

  const expected = new Set(plan.checks.map(c => key(c.surface, c.ruleId)));
  const seen = new Set<string>();
  let resultsValid = true;
  for (const check of checks) {
    const id = key(check.surface, check.ruleId);
    if (!expected.has(id) || seen.has(id)) {
      errors.push({ code: "UNEXPECTED_OR_DUPLICATE_CHECK", surface: check.surface, ruleId: check.ruleId });
      resultsValid = false;
      continue;
    }
    seen.add(id);
    const inventory = bySurface.get(check.surface);
    if (!inventory || (!terminal.has(check.status) && !incomplete.has(check.status)) ||
        !validCoverage(check, inventory)) {
      errors.push({ code: "INVALID_CHECK_RESULT", surface: check.surface, ruleId: check.ruleId });
      resultsValid = false;
    }
  }
  for (const check of plan.checks) {
    if (!seen.has(key(check.surface, check.ruleId))) {
      errors.push({ code: "MISSING_CHECK", surface: check.surface, ruleId: check.ruleId });
      resultsValid = false;
    }
  }

  const rulesCompleted = planValid && resultsValid && expected.size > 0 &&
    checks.every(check => terminal.has(check.status));
  const hasFindings = checks.some(check => check.findings.length > 0);
  const thresholdExceeded = Object.hasOwn(RISK_ORDER, failOn) && checks.some(check =>
    check.findings.some(f => Object.hasOwn(RISK_ORDER, f.rule.risk) &&
      RISK_ORDER[f.rule.risk] >= RISK_ORDER[failOn]));
  const hasToolErrors = errors.length > 0;

  const complete = surfacesInspected && rulesCompleted && !hasToolErrors;
  return Object.freeze({
    surfacesInspected,
    rulesCompleted,
    hasFindings,
    failOn,
    thresholdExceeded,
    thresholdStatus: thresholdExceeded ? "exceeded" : complete ? "not-exceeded" : "unknown",
    hasRuleErrors: checks.some(check => check.status === "error"),
    hasPartialChecks: checks.some(check => check.status === "partial"),
    hasToolErrors,
    toolErrors: Object.freeze(errors.map(error => Object.freeze({ ...error }))),
    complete,
  });
}
