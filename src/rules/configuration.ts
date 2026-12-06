import { TextDecoder } from "node:util";
import type { CheckResult, RuleExplanation, SurfaceInventory } from "../types.js";
import type { ScanBudget } from "../scan/budget.js";
import { RuleRun } from "./shared.js";

const missing: RuleExplanation = {
  ruleId: "CFG-001", title: "No explicit npm files allowlist",
  category: "configuration", risk: "medium",
  explanation: "The manifest does not declare a files allowlist. Actual package contents depend on npm's packaging rules and the build output.",
  recommendation: "Declare intended package files and inspect a separately prepared release artifact.",
};

const broad: RuleExplanation = {
  ...missing, ruleId: "CFG-002", title: "Broad npm files pattern",
  explanation: "The declared allowlist contains a broad inclusion pattern. It does not by itself establish the actual published contents.",
  recommendation: "Prefer narrowly scoped package paths and inspect the supplied archive.",
};

function mightHideManifest(inv: SurfaceInventory): boolean {
  return inv.skippedUnintentionally.some(s => s.scope !== "unrepresentable") ||
    inv.skippedByPolicy.some(s => s.scope === "surface" || s.path === "package.json" ||
      (s.scope === "subtree" && s.path === "."));
}

export async function runConfigurationRule(inv: SurfaceInventory, budget: ScanBudget): Promise<CheckResult> {
  const manifest = inv.entries.find(e => e.path === "package.json");
  const run = new RuleRun("configuration", inv, budget, manifest ? 1 : 0);
  if (inv.unavailableReason !== undefined) return run.finish("not-checked", inv.unavailableReason);
  if (!manifest) {
    return mightHideManifest(inv)
      ? run.finish("partial", "Presence of package.json could not be established")
      : run.finish("not-applicable", "No package.json in the inspected scope");
  }
  if (budget.remainingMs === 0) {
    run.skip(manifest.path, "unintentional", "Scan deadline reached");
    return run.finish();
  }
  const read = await inv.reader.read(manifest.path);
  if (read.status !== "read") {
    run.skip(manifest.path, "unintentional", "Required manifest content unavailable");
    return run.finish();
  }

  let pkg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(read.data));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid manifest object");
    }
    pkg = parsed as Record<string, unknown>;
    if (Object.hasOwn(pkg, "files") && (!Array.isArray(pkg.files) ||
        pkg.files.some(value => typeof value !== "string"))) throw new Error("Invalid files field");
  } catch {
    run.skip(manifest.path, "unintentional", "Manifest is invalid JSON or has an invalid files field");
    return run.finish("error", "Could not evaluate package.json");
  }

  const allowlist = pkg.files as string[] | undefined;
  const rule = allowlist === undefined ? missing :
    allowlist.some(value => ["*", "**", "**/*", "**/**", "*/**", ".", "./", "./**", "./**/*", "./**/**", "./*/**"].includes(value.trim())) ? broad : undefined;
  if (rule && !run.add({ rule, surface: inv.surface, path: manifest.path })) {
    run.skip(manifest.path, "unintentional", "Finding or time budget reached");
  } else {
    run.coverage.filesScanned++;
  }
  return run.finish();
}
