/**
 * The call log (`docs/editor-extensions.md`, "The call log"): per extension,
 * in memory, the last 2 MiB of lines, shown by the command line's "Show Log of …" row.
 *
 * - **Arguments are summarized, never copied.** A member's arguments are
 *   logged by what each one is (`ARGUMENT_KINDS`): a file path, an id, a
 *   URL's origin, a program's name, text the person sees anyway. Anything
 *   else, and every member not in the table, is logged as its type and size
 *   alone: buffer text, clipboard contents, edits and bodies never appear.
 * - **Secrets never.** Every value DevHub handed out (`Redactions`, which
 *   the secrets add to) is replaced by exact match in every line, the
 *   part's own `log.*` lines included.
 * - It is never written to disk.
 */

import type { JsonValue } from "../../ipc/extensionHost.js";

/** What the log keeps of one extension: its last 2 MiB. */
export const CALL_LOG_BYTES = 2 * 1024 * 1024;

/** What an argument is, for its summary. */
type ArgumentKind =
  /** A file path or an id: logged as it is. */
  | "name"
  /** A URL: its origin alone. */
  | "origin"
  /** An argv: its program alone, and the count. */
  | "program"
  /** Text the person sees anyway (a notification, a question). */
  | "shown"
  /** Anything else: its type and size. */
  | "size";

/** The arguments each member logs by name; every other one by size. */
const ARGUMENT_KINDS: Readonly<Record<string, readonly ArgumentKind[]>> = {
  "part.call": ["name"],
  "workspaces.get": ["name"],
  "storage.get": ["name"],
  "storage.set": ["name", "size"],
  "secrets.get": ["name"],
  "secrets.set": ["name", "size"],
  "commands.register": ["name", "shown"],
  "frames.serve": ["name"],
  "agents.beside": ["name"],
  "agents.list": ["name"],
  "agents.send": ["name", "size"],
  "links.open": ["name"],
  "ui.notify": ["name", "shown"],
  "ui.ask": ["shown"],
  "ui.input": ["shown"],
  "browser.open": ["origin"],
  "browser.pickElement": ["name"],
  "host.readFile": ["name"],
  "host.writeFile": ["name", "size"],
  "host.exec": ["program"],
  "host.fetch": ["origin", "size"],
  "languages.sendRequest": ["name", "name", "size"],
  "languages.sendNotification": ["name", "name", "size"],
  "languages.onRequest": ["name", "name"],
  "languages.onNotification": ["name", "name"],
  "languages.middleware": ["name", "size", "size"],
  "languages.resolveLaunch": ["name"],
  "workspace.settings.get": ["name", "name"],
  "workspace.settings.set": ["name", "name", "size"],
  "workspace.settings.onDidChange": ["name"],
  "languages.setStatus": ["name", "size"],
  "languages.ignoreNotifications": ["name", "size"],
  "workspace.attachContainer": ["name", "size", "name"],
  "workspace.storage.get": ["name", "name"],
  "workspace.storage.set": ["name", "name", "size"],
  "workspace.terminal.run": ["name", "program", "size"],
  "workspace.editor.open": ["name", "name", "size"],
  "workspace.editor.documents": ["name"],
  "workspace.editor.read": ["name", "name"],
  "workspace.editor.edit": ["name", "name", "size", "size"],
  "workspace.editor.onDidChange": ["name"],
  "workspace.editor.listBuffer": ["name", "shown", "size"],
  "decorations.set": ["name", "name", "name", "size"],
  "diagnostics.set": ["name", "name", "name", "size"],
  "listBuffer.append": ["name", "size"],
  "listBuffer.close": ["name"],
  "page.render": ["name", "size"],
  "page.onAction": ["name"],
  "page.onDidShow": ["name"],
  "page.onDidHide": ["name"],
  "page.onDidClose": ["name"],
  "page.setBadge": ["name", "shown"],
  "page.setNotices": ["name", "size"],
  "page.reveal": ["name", "size"],
  "frame.post": ["name", "name", "size"],
  "frame.onMessage": ["name", "name"],
};

function size(value: JsonValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return `<text, ${String(value.length)} chars>`;
  if (typeof value === "number" || typeof value === "boolean") {
    return `<${typeof value}>`;
  }
  if (Array.isArray(value)) return `<${String(value.length)} items>`;
  return `<object, ${String(Object.keys(value).length)} keys>`;
}

function summarize(kind: ArgumentKind, value: JsonValue): string {
  switch (kind) {
    case "name":
    case "shown":
      return typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
        ? JSON.stringify(value)
        : size(value);
    case "origin":
      if (typeof value !== "string") return size(value);
      try {
        return new URL(value).origin;
      } catch {
        return "<not a URL>";
      }
    case "program":
      return Array.isArray(value) && typeof value[0] === "string"
        ? `${JSON.stringify(value[0])} +${String(value.length - 1)} args`
        : size(value);
    case "size":
      return size(value);
  }
}

/** A member's arguments as the log shows them. */
export function summarizeArguments(
  member: string,
  args: readonly JsonValue[],
): string {
  const kinds = ARGUMENT_KINDS[member] ?? [];
  return args
    .map((value, index) => summarize(kinds[index] ?? "size", value))
    .join(", ");
}

/** Every value DevHub handed out, replaced by exact match. */
export class Redactions {
  readonly #values = new Set<string>();

  /** A value handed out (a secret): never in a line from now on. */
  add(value: string): void {
    if (value.length > 0) this.#values.add(value);
  }

  apply(text: string): string {
    let out = text;
    // Longest first, so a secret that contains another is gone whole.
    for (const value of [...this.#values].sort((a, b) => b.length - a.length)) {
      out = out.replaceAll(value, "‹redacted›");
    }
    return out;
  }
}

/** One extension's log: its last `CALL_LOG_BYTES` of lines. */
export class CallLog {
  readonly #redactions: Redactions;
  readonly #limit: number;
  readonly #lines: string[] = [];
  #bytes = 0;

  constructor(redactions: Redactions, limit = CALL_LOG_BYTES) {
    this.#redactions = redactions;
    this.#limit = limit;
  }

  add(line: string): void {
    const kept = this.#redactions.apply(line);
    this.#lines.push(kept);
    this.#bytes += kept.length * 2;
    while (this.#bytes > this.#limit && this.#lines.length > 1) {
      this.#bytes -= (this.#lines.shift() ?? "").length * 2;
    }
  }

  lines(): readonly string[] {
    // Applied again: a value handed out after a line was written.
    return this.#lines.map((line) => this.#redactions.apply(line));
  }
}
