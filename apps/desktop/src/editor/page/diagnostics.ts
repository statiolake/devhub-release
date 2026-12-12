/**
 * The page's diagnostics (`docs/editor-extensions.md` "Features, keys and
 * how each is drawn"): a buffer's are the language servers' (`lsp/diagnostics`,
 * through `PageHosts`) joined with an extension's (`editor.diagnostics(source)`),
 * sorted, as `]d` and `CTRL-W d` read them. `markers.ts` draws them as Monaco
 * markers in the theme's roles; the status bar counts them (`statusCounts`).
 */

import { sortDiagnostics, type Diagnostic } from "../core/languageFeatures";
import type { StatusBar } from "./frames";

/** The sources that are not language servers: an extension's, by source name and file. */
export class ExtensionDiagnostics {
  readonly #by = new Map<string, Map<string, readonly Diagnostic[]>>();

  constructor(private readonly changed: () => void) {}

  /**
   * `editor.diagnostics(source).set(file, items)`: `items` replace the
   * source's for the file (none clears them). The source names each item
   * that names none. Two extensions' sources of one name are apart
   * (`extension`).
   */
  set(
    source: string,
    file: string,
    items: readonly Diagnostic[],
    extension = "",
  ): void {
    const key = `${extension}\u0000${source}`;
    let files = this.#by.get(key);
    if (files === undefined) {
      files = new Map();
      this.#by.set(key, files);
    }
    if (items.length === 0) files.delete(file);
    else
      files.set(
        file,
        items.map((one) => ({ source, ...one })),
      );
    this.changed();
  }

  /** Every extension's, gone (a new broker gives its own again). */
  clear(): void {
    if (this.#by.size === 0) return;
    this.#by.clear();
    this.changed();
  }

  /** Every file the extensions have diagnostics for, with them (unsorted). */
  files(): ReadonlyMap<string, readonly Diagnostic[]> {
    const all = new Map<string, Diagnostic[]>();
    for (const files of this.#by.values())
      for (const [file, items] of files)
        all.set(file, [...(all.get(file) ?? []), ...items]);
    return all;
  }

  /** The language servers' diagnostics of a buffer and the extensions' of its file, sorted. */
  join(
    servers: readonly Diagnostic[],
    file: string | undefined,
  ): readonly Diagnostic[] {
    if (file === undefined) return servers;
    const all = [...servers];
    for (const files of this.#by.values()) all.push(...(files.get(file) ?? []));
    return all.length === servers.length ? servers : sortDiagnostics(all);
  }
}

const plural = (n: number, one: string): string =>
  `${String(n)} ${one}${n === 1 ? "" : "s"}`;

/** The status bar's item (`2 errors, 1 warning`); none without an error or a warning. */
export function statusCounts(
  list: readonly Diagnostic[],
): Pick<StatusBar, "diagnostics"> {
  const count = (s: Diagnostic["severity"]) =>
    list.filter((d) => d.severity === s).length;
  const errors = count("error");
  const warnings = count("warning");
  if (errors + warnings === 0) return {};
  const parts = [
    ...(errors > 0 ? [plural(errors, "error")] : []),
    ...(warnings > 0 ? [plural(warnings, "warning")] : []),
  ];
  const infos = count("info");
  const hints = count("hint");
  const rest = [
    ...(infos > 0 ? [plural(infos, "information")] : []),
    ...(hints > 0 ? [plural(hints, "hint")] : []),
  ];
  return {
    diagnostics: {
      label: parts.join(", "),
      detail: [...parts, ...rest].join(", "),
      errors: errors > 0,
    },
  };
}
