import { SURFACES, type ScanPlan, type Surface } from "../types.js";

export function buildScanPlan(
  requestedSurfaces: readonly Surface[],
  ruleIds: readonly string[],
): ScanPlan {
  if (
    requestedSurfaces.length === 0 ||
    new Set(requestedSurfaces).size !== requestedSurfaces.length ||
    requestedSurfaces.some(surface => !SURFACES.includes(surface))
  ) {
    throw new Error("Invalid surface plan");
  }
  if (
    ruleIds.length === 0 ||
    new Set(ruleIds).size !== ruleIds.length ||
    ruleIds.some(id => typeof id !== "string" || id.trim().length === 0)
  ) {
    throw new Error("Invalid rule plan");
  }
  const surfaces = Object.freeze([...requestedSurfaces]);
  const rules = Object.freeze([...ruleIds]);
  const checks = Object.freeze(surfaces.flatMap(surface =>
    rules.map(ruleId => Object.freeze({ surface, ruleId })),
  ));
  return Object.freeze({ requestedSurfaces: surfaces, ruleIds: rules, checks });
}
