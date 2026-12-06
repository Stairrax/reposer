import type { CheckResult, FindingGroup, Surface } from "../types.js";

export function groupFindings(checks: readonly CheckResult[]): FindingGroup[] {
  const groups = new Map<string, { group: FindingGroup; surfaces: Set<Surface> }>();
  for (const check of checks) {
    for (const finding of check.findings) {
      const key = JSON.stringify([finding.rule.ruleId, finding.rule.risk, finding.path,
        finding.line ?? null, finding.column ?? null]);
      const current = groups.get(key);
      if (current) {
        current.surfaces.add(finding.surface);
        current.group = { ...current.group, occurrences: current.group.occurrences + 1 };
      } else {
        groups.set(key, {
          group: {
            rule: finding.rule, path: finding.path,
            ...(finding.line === undefined ? {} : { line: finding.line }),
            ...(finding.column === undefined ? {} : { column: finding.column }),
            surfaces: [], occurrences: 1,
          },
          surfaces: new Set([finding.surface]),
        });
      }
    }
  }
  return [...groups.values()].map(({ group, surfaces }) => ({ ...group, surfaces: [...surfaces] }));
}
