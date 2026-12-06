import { performance } from "node:perf_hooks";

export interface ScanLimits {
  readonly maxFileBytes: number;
  readonly maxContentBytes: number;
  readonly maxEntries: number;
  readonly maxFindings: number;
  readonly maxDurationMs: number;
  readonly maxGitOutputBytes: number;
  readonly maxGitDurationMs: number;
  readonly maxArchiveBytes: number;
  readonly maxExpandedArchiveBytes: number;
}

export const DEFAULT_LIMITS: ScanLimits = Object.freeze({
  maxFileBytes: 2 * 1024 * 1024,
  maxContentBytes: 64 * 1024 * 1024,
  maxEntries: 50_000,
  maxFindings: 10_000,
  maxDurationMs: 120_000,
  maxGitOutputBytes: 16 * 1024 * 1024,
  maxGitDurationMs: 30_000,
  maxArchiveBytes: 16 * 1024 * 1024,
  maxExpandedArchiveBytes: 64 * 1024 * 1024,
});

export class ScanBudget {
  readonly limits: ScanLimits;
  readonly deadline: number;
  #entries = 0;
  #bytes = 0;
  #findings = 0;
  #gitCommands = 0;
  #exhausted = new Set<keyof ScanLimits>();

  constructor(overrides: Partial<ScanLimits> = {}) {
    const limits = { ...DEFAULT_LIMITS, ...overrides };
    for (const [key, value] of Object.entries(limits)) {
      if (!Object.hasOwn(DEFAULT_LIMITS, key) || !Number.isSafeInteger(value) || value <= 0 ||
          value > DEFAULT_LIMITS[key as keyof ScanLimits]) {
        throw new RangeError("Invalid scan limit");
      }
    }
    this.limits = Object.freeze(limits);
    this.deadline = performance.now() + limits.maxDurationMs;
  }

  get remainingMs(): number {
    const remaining = Math.max(0, Math.ceil(this.deadline - performance.now()));
    if (remaining === 0) this.#exhausted.add("maxDurationMs");
    return remaining;
  }

  claimEntry(): boolean {
    if (this.remainingMs === 0) return false;
    if (this.#entries >= this.limits.maxEntries) {
      this.#exhausted.add("maxEntries");
      return false;
    }
    this.#entries++;
    return true;
  }

  claimContent(size: number): boolean {
    if (!Number.isSafeInteger(size) || size < 0 || this.remainingMs === 0) return false;
    if (size > this.limits.maxFileBytes) {
      this.#exhausted.add("maxFileBytes");
      return false;
    }
    if (size > this.limits.maxContentBytes - this.#bytes) {
      this.#exhausted.add("maxContentBytes");
      return false;
    }
    this.#bytes += size;
    return true;
  }

  claimFinding(): boolean {
    if (this.remainingMs === 0) return false;
    if (this.#findings >= this.limits.maxFindings) {
      this.#exhausted.add("maxFindings");
      return false;
    }
    this.#findings++;
    return true;
  }

  recordGitCommand(): void {
    this.#gitCommands++;
  }

  get exhausted(): readonly (keyof ScanLimits)[] {
    return [...this.#exhausted].sort();
  }

  get usage() {
    return { entries: this.#entries, contentBytes: this.#bytes, findings: this.#findings, gitCommands: this.#gitCommands };
  }
}
