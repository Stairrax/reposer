export const MAX_REPORT_BYTES = 32 * 1024 * 1024;

export class ReportLimitError extends Error {
  constructor() {
    super("Report exceeds the output size limit; narrow the requested scope");
  }
}

export class BoundedText {
  private readonly chunks: string[] = [];
  private pending = "";
  private bytes = 0;

  constructor(private readonly maxBytes = MAX_REPORT_BYTES) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_REPORT_BYTES) {
      throw new RangeError("Invalid report size limit");
    }
  }

  append(value: string): void {
    const bytes = Buffer.byteLength(value);
    if (bytes > this.maxBytes - this.bytes) throw new ReportLimitError();
    this.bytes += bytes;
    this.pending += value;
    if (this.pending.length >= 16_384) {
      this.chunks.push(this.pending);
      this.pending = "";
    }
  }

  finish(): string {
    return this.chunks.join("") + this.pending;
  }
}
