import type { CheckResult, RuleExplanation, SurfaceInventory } from "../types.js";
import type { ScanBudget } from "../scan/budget.js";
import { RuleRun } from "./shared.js";

const distributed: RuleExplanation = {
  ruleId: "SF-001", title: "Potentially sensitive filename on a distribution surface",
  category: "sensitive-file", risk: "medium",
  explanation: "The filename conventionally holds credentials or private configuration. The name alone does not establish that it contains secrets.",
  recommendation: "Review its contents privately and exclude real credentials from the commit or artifact.",
};

const local: RuleExplanation = {
  ...distributed, ruleId: "SF-002", title: "Potentially sensitive local filename", risk: "info",
  explanation: "This filename may legitimately exist in a local working directory. Its presence does not establish that it is distributed.",
  recommendation: "Keep real credentials local and check the Git and artifact exposure matrix.",
};

function sensitive(name: string): boolean {
  const base = name.split("/").at(-1)?.toLowerCase() ?? "";
  if (/^\.env\.(?:example|sample|template|dist)$/.test(base)) return false;
  return /^(?:\.env(?:\..*)?|id_(?:rsa|dsa|ed25519|ecdsa|ed25519_sk|ecdsa_sk)|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials)$/.test(base) ||
    /\.(?:pem|key|p12|pfx|jks|keystore)$/.test(base);
}

export async function runSensitiveFilesRule(inv: SurfaceInventory, budget: ScanBudget): Promise<CheckResult> {
  const run = new RuleRun("sensitive-files", inv, budget, inv.entries.length);
  if (inv.unavailableReason !== undefined) return run.finish("not-checked", inv.unavailableReason);
  for (const entry of inv.entries) {
    if (budget.remainingMs === 0 ||
        (sensitive(entry.path) && !run.add({
          rule: inv.surface === "local" ? local : distributed,
          surface: inv.surface, path: entry.path,
        }))) {
      run.skip(entry.path, "unintentional", "Finding or time budget reached");
      continue;
    }
    run.coverage.filesScanned++;
  }
  return run.finish();
}
