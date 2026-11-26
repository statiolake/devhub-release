/**
 * Words for any thrown value, for the catch-alls that show one: never empty,
 * never a secret. Kept apart from `wire.ts` so the page can use it too.
 */

/**
 * Secrets a failure's own words can carry — an API key echoed in a CLI's
 * complaint, a token in a URL git printed — replaced before they are shown or
 * logged. A notice is copied into bug reports; a key in it is a leaked key.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]+/gu,
  /\bsk-[A-Za-z0-9_-]{20,}/gu,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/gu,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/gu,
  /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{16,}/giu,
  /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|secret)\s*[=:]\s*)("?)[^\s"&,;]+/giu,
  /(\/\/[^/\s:@]+:)[^/\s@]+@/gu,
];

export function scrubSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...match: unknown[]) => {
      const whole = String(match[0]);
      if (whole.startsWith("//")) return `${String(match[1])}[redacted]@`;
      const keyed = match[1];
      if (typeof keyed === "string" && /[=:]\s*$/u.test(keyed))
        return `${keyed}${String(match[2] ?? "")}[redacted]`;
      if (typeof keyed === "string" && /^(Bearer|Basic|token)$/iu.test(keyed))
        return `${keyed} [redacted]`;
      return "[redacted]";
    });
  }
  return out;
}

function describeValue(value: unknown, depth: number): string {
  const wire = (value as { wire?: { summary?: unknown; detail?: unknown } })
    ?.wire;
  if (value instanceof Error && typeof wire?.summary === "string") {
    return typeof wire.detail === "string" && wire.detail.length > 0
      ? `${wire.summary} ${wire.detail}`
      : wire.summary;
  }
  if (value instanceof Error) {
    const own =
      value.message.trim().length > 0
        ? value.message.trim()
        : `${value.name || "Error"} with no message`;
    const parts = [own];
    if (value instanceof AggregateError && depth < 3) {
      for (const inner of value.errors.slice(0, 5))
        parts.push(describeValue(inner, depth + 1));
    }
    const cause: unknown = (value as { cause?: unknown }).cause;
    if (cause !== undefined && depth < 3) {
      const said = describeValue(cause, depth + 1);
      if (!own.includes(said)) parts.push(`caused by: ${said}`);
    }
    return parts.join("; ");
  }
  if (typeof value === "string")
    return value.trim().length > 0 ? value.trim() : "an empty message";
  if (value === undefined || value === null)
    return `no reason was given (${String(value)} was thrown)`;
  if (typeof value === "object") {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0)
      return message.trim();
    try {
      const json = JSON.stringify(value);
      if (json !== undefined && json !== "{}") return json;
    } catch {
      // A cycle: fall through to its tag.
    }
    return `a value with no message (${Object.prototype.toString.call(value)})`;
  }
  return String(value);
}

/**
 * Any thrown value as a sentence that is never empty: its message, what it
 * was caused by, and for a thrown non-`Error` what it was, with secrets
 * scrubbed. The detail every catch-all carries.
 */
export function describeFailure(error: unknown): string {
  return scrubSecrets(describeValue(error, 0));
}
