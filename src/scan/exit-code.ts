import type { ExitCode, ScanOutcome } from "../types.js";

export function resolveExitCode(outcome: ScanOutcome): ExitCode {
  if (outcome.hasToolErrors) return 3;
  if (outcome.thresholdExceeded) return 1;
  if (!outcome.complete) return 2;
  return 0;
}
