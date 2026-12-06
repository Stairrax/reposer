import { validPath } from "../inventory/shared.js";
import { SURFACES, type InventoryEvidence, type Surface, type Presence, type InventoryEntry, type SkippedEntry, type ExposureMatrix, type ExposureRow, type ContentComparison } from "../types.js";

function bySurface<T>(make: (surface: Surface) => T): Record<Surface, T> {
  return Object.fromEntries(SURFACES.map(surface => [surface, make(surface)])) as Record<Surface, T>;
}

function exclusionIndex(skips: readonly SkippedEntry[]): (path: string) => boolean {
  const entries = new Set<string>();
  const subtrees = new Set<string>();
  let all = false;
  let unsupported = false;
  for (const skip of skips) {
    if (skip.scope === "unrepresentable") unsupported = true;
    else if (skip.scope === "surface" || (skip.scope === "subtree" && skip.path === ".")) all = true;
    else {
      entries.add(skip.path);
      if (skip.scope === "subtree") subtrees.add(skip.path);
    }
  }
  return path => {
    if (all || entries.has(path) || (unsupported && !validPath(path))) return true;
    let end = path.lastIndexOf("/");
    while (end >= 0) {
      if (subtrees.has(path.slice(0, end))) return true;
      end = path.lastIndexOf("/", end - 1);
      if (end === 0) {
        if (subtrees.has("")) return true;
        break;
      }
    }
    return false;
  };
}

function compare(from: InventoryEntry, to: InventoryEntry): ContentComparison["relation"] {
  if (from.kind !== "file" || to.kind !== "file") return "unknown";
  const digest = /^[a-f0-9]{64}$/;
  if (!from.contentHash || !to.contentHash ||
      !digest.test(from.contentHash) || !digest.test(to.contentHash)) return "unknown";
  if (from.contentHash === to.contentHash) return "same";
  if (from.normalizedTextHash && to.normalizedTextHash &&
      digest.test(from.normalizedTextHash) && digest.test(to.normalizedTextHash) &&
      from.normalizedTextHash === to.normalizedTextHash) return "line-endings-only";
  return "different";
}

export function buildExposureMatrix(
  inventories: readonly InventoryEvidence[],
  requested: readonly Surface[],
): ExposureMatrix {
  const groups = bySurface(surface => inventories.filter(i => i.surface === surface));
  const requestedSet = new Set(requested);
  const paths = new Set<string>();
  const entries = bySurface(surface => {
    const index = new Map<string, InventoryEntry[]>();
    if (!requestedSet.has(surface)) return index;
    for (const inv of groups[surface]) {
      for (const entry of inv.entries) {
        paths.add(entry.path);
        const existing = index.get(entry.path) ?? [];
        existing.push(entry);
        index.set(entry.path, existing);
      }
    }
    return index;
  });

  const broadOmissions = bySurface(surface => groups[surface].some(inv =>
    inv.skippedUnintentionally.some(skip => skip.scope !== "unrepresentable")));
  const unrepresentable = bySurface(surface => groups[surface].some(inv =>
    inv.skippedUnintentionally.some(skip => skip.scope === "unrepresentable")));
  const excludedByPolicy = bySurface(surface => exclusionIndex(groups[surface].flatMap(inv => inv.skippedByPolicy)));
  const rows: ExposureRow[] = [];
  for (const path of [...paths].sort()) {
    const present = bySurface<Presence>(surface => {
      if (!requestedSet.has(surface) || groups[surface].length !== 1) return "unknown";
      if (entries[surface].has(path)) return "present";
      const inv = groups[surface][0]!;
      if (inv.unavailableReason !== undefined ||
          broadOmissions[surface] || (unrepresentable[surface] && !validPath(path)) ||
          excludedByPolicy[surface](path)) return "unknown";
      return "absent";
    });

    const comparisons: ContentComparison[] = [];
    const notes: string[] = [];
    for (let i = 0; i < SURFACES.length; i++) {
      const from = SURFACES[i]!;
      for (const to of SURFACES.slice(i + 1)) {
        if (present[from] !== "present" || present[to] !== "present") continue;
        const a = entries[from].get(path) ?? [];
        const b = entries[to].get(path) ?? [];
        const relation = a.length === 1 && b.length === 1 ? compare(a[0]!, b[0]!) : "unknown";
        comparisons.push({ from, to, relation });
        if (a.length === 1 && b.length === 1 && a[0]!.kind !== b[0]!.kind) {
          notes.push(`Entry kind differs between ${from} and ${to}.`);
        }
      }
    }
    if (present.artifact === "present") {
      if (present.committed === "absent") {
        notes.push("Present in the supplied artifact but absent from the inspected committed snapshot.");
      } else if (present.committed === "unknown") {
        notes.push("Inconclusive: committed-snapshot presence is unknown for this artifact entry.");
      } else {
        const relation = comparisons.find(c => c.from === "committed" && c.to === "artifact")?.relation;
        if (relation === "different") notes.push("Artifact bytes differ from the committed snapshot.");
        if (relation === "line-endings-only") notes.push("Artifact bytes differ from the committed snapshot only in LF/CRLF line endings.");
        if (relation === "unknown") notes.push("Artifact and committed content could not be compared.");
      }
    }
    if (present.local === "present" &&
        present.staged === "absent" &&
        present.committed === "absent" &&
        present.artifact === "absent") {
      notes.push("Present only in the inspected working directory within the requested scope.");
    }
    rows.push({ path, present, comparisons, notes });
  }

  const unchecked = bySurface(surface => {
    const invs = requestedSet.has(surface) ? groups[surface] : [];
    const reasons = invs.flatMap(inv => inv.unavailableReason === undefined ? [] : [inv.unavailableReason]);
    return {
      byPolicy: invs.flatMap(inv => inv.skippedByPolicy),
      unintentionally: invs.flatMap(inv => inv.skippedUnintentionally),
      ...(requestedSet.has(surface) && invs.length !== 1
        ? { unavailableReason: "Missing or ambiguous inventory" }
        : reasons.length > 0 ? { unavailableReason: reasons.join("; ") } : {}),
    };
  });

  return { surfaces: [...requestedSet], rows, unchecked };
}
