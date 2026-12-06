import type { ScanReport } from "../types.js";
import { BoundedText, MAX_REPORT_BYTES } from "./bounded.js";

export function renderJson(report: ScanReport, maxBytes = MAX_REPORT_BYTES): string {
  const out = new BoundedText(maxBytes);

  function write(value: unknown): void {
    if (Array.isArray(value)) {
      out.append("[");
      for (let i = 0; i < value.length; i++) {
        if (i) out.append(",");
        write(value[i] ?? null);
      }
      out.append("]");
    } else if (value !== null && typeof value === "object") {
      out.append("{");
      let first = true;
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        if (!first) out.append(",");
        first = false;
        out.append(JSON.stringify(key) + ":");
        write(item);
      }
      out.append("}");
    } else {
      out.append(JSON.stringify(value) ?? "null");
    }
  }

  write(report);
  return out.finish();
}
