export const SURFACES = ["local", "staged", "committed", "artifact"] as const;
export type Surface = typeof SURFACES[number];
export type Presence = "present" | "absent" | "unknown";
export type EntryKind = "file" | "symlink" | "other";
export type RiskLevel = "info" | "low" | "medium" | "high" | "critical";

export const RISK_ORDER: Readonly<Record<RiskLevel, number>> = Object.freeze({
  info: 0, low: 1, medium: 2, high: 3, critical: 4,
});

export type CheckStatus = "pass" | "fail" | "partial" | "not-applicable" | "not-checked" | "error";
export type RuleCategory = "secret" | "sensitive-file" | "configuration";

export interface RuleExplanation {
  readonly ruleId: string;
  readonly title: string;
  readonly category: RuleCategory;
  readonly risk: RiskLevel;
  readonly explanation: string;
  readonly recommendation: string;
  readonly references?: readonly string[];
}

export interface Finding {
  readonly rule: RuleExplanation;
  readonly surface: Surface;
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
}

export interface RuleCoverage {
  readonly filesSeen: number;
  readonly filesApplicable: number;
  readonly filesScanned: number;
  readonly filesSkippedByPolicy: number;
  readonly filesSkippedUnintentionally: number;
}

export interface RuleSkip {
  readonly path: string;
  readonly kind: "policy" | "unintentional";
  readonly reason: string;
}

export interface CheckResult {
  readonly ruleId: string;
  readonly surface: Surface;
  readonly status: CheckStatus;
  readonly findings: readonly Finding[];
  readonly reason?: string;
  readonly coverage: RuleCoverage;
  readonly durationMs: number;
  readonly skipped?: readonly RuleSkip[];
  readonly skippedDetailsOmitted?: number;
}

export interface InventoryEntry {
  readonly surface: Surface;
  readonly path: string;
  readonly kind: EntryKind;
  readonly size?: number;
  readonly contentHash?: string;
  readonly normalizedTextHash?: string;
}

export interface SkippedEntry {
  readonly path: string;
  readonly reason: string;
  readonly scope?: "entry" | "subtree" | "surface" | "unrepresentable";
}

export type ContentReadResult =
  | { readonly status: "read"; readonly data: Uint8Array }
  | { readonly status: "policy-skip" | "unavailable"; readonly reason: string };

export interface ContentReader {
  read(path: string): Promise<ContentReadResult>;
}

export interface SurfaceInventory {
  readonly surface: Surface;
  readonly entries: readonly InventoryEntry[];
  readonly skippedByPolicy: readonly SkippedEntry[];
  readonly skippedUnintentionally: readonly SkippedEntry[];
  readonly reader: ContentReader;
  readonly unavailableReason?: string;
}

export type InventoryEvidence = Omit<SurfaceInventory, "reader">;

export interface PlannedCheck {
  readonly ruleId: string;
  readonly surface: Surface;
}

export interface ScanPlan {
  readonly requestedSurfaces: readonly Surface[];
  readonly ruleIds: readonly string[];
  readonly checks: readonly PlannedCheck[];
}

export interface ToolError {
  readonly code: string;
  readonly surface?: Surface;
  readonly ruleId?: string;
}

export interface ScanOutcome {
  readonly complete: boolean;
  readonly surfacesInspected: boolean;
  readonly rulesCompleted: boolean;
  readonly hasFindings: boolean;
  readonly failOn: RiskLevel;
  readonly thresholdExceeded: boolean;
  readonly thresholdStatus: "exceeded" | "not-exceeded" | "unknown";
  readonly hasRuleErrors: boolean;
  readonly hasPartialChecks: boolean;
  readonly hasToolErrors: boolean;
  readonly toolErrors: readonly ToolError[];
}

export interface ContentComparison {
  readonly from: Surface;
  readonly to: Surface;
  readonly relation: "same" | "line-endings-only" | "different" | "unknown";
}

export interface ExposureRow {
  readonly path: string;
  readonly present: Readonly<Record<Surface, Presence>>;
  readonly comparisons: readonly ContentComparison[];
  readonly notes: readonly string[];
}

export interface ExposureMatrix {
  readonly surfaces: readonly Surface[];
  readonly rows: readonly ExposureRow[];
  readonly unchecked: Readonly<Record<Surface, {
    readonly byPolicy: readonly SkippedEntry[];
    readonly unintentionally: readonly SkippedEntry[];
    readonly unavailableReason?: string;
  }>>;
}

export interface ReportSummary {
  readonly findings: number;
  readonly byRisk: Readonly<Record<RiskLevel, number>>;
  readonly inspectedSurfaces: readonly Surface[];
  readonly skippedSurfaces: Readonly<Partial<Record<Surface, string>>>;
}

export interface FindingGroup {
  readonly rule: RuleExplanation;
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly surfaces: readonly Surface[];
  readonly occurrences: number;
}

export interface ScanMetrics {
  readonly processingOrder: readonly Surface[];
  readonly budget: {
    readonly limits: Readonly<import("./scan/budget.js").ScanLimits>;
    readonly usage: Readonly<{ entries: number; contentBytes: number; findings: number; gitCommands: number }>;
    readonly exhausted: readonly (keyof import("./scan/budget.js").ScanLimits)[];
  };
  readonly collectors: Readonly<Partial<Record<Surface, { durationMs: number; entries: number; gitCommands: number }>>>;
  readonly rulesMs: number;
  readonly analysisMs: number;
  readonly totalMs: number;
}

export interface ScanReport {
  readonly schemaVersion: 1;
  readonly toolVersion: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly target: string;
  readonly requestedSurfaces: readonly Surface[];
  readonly warnings: readonly string[];
  readonly checks: readonly CheckResult[];
  readonly exposure: ExposureMatrix;
  readonly findingGroups: readonly FindingGroup[];
  readonly metrics: ScanMetrics;
  readonly summary: ReportSummary;
  readonly outcome: ScanOutcome;
}

export type ExitCode = 0 | 1 | 2 | 3;
