/**
 * The page's diagnostics (`docs/language-servers.md` "Features, keys and how
 * each is drawn"): a buffer's language servers' joined with an extension's.
 */

import {
  SEVERITIES,
  SEVERITY_WORDS,
  sortDiagnostics,
  type Diagnostic,
} from "../../model/languageRequests";
import type { StatusBarFacts } from "./frames";
import { countedWords } from "../../model/amounts";

/** By source name (with its extension) and file. */
export class ExtensionDiagnostics {
  readonly #by = new Map<string, Map<string, readonly Diagnostic[]>>();

  constructor(private readonly changed: () => void) {}

  /**
   * `items` replace the source's for the file (none clears them). Two
   * extensions' sources of one name are apart (`extension`).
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

  /** By the file's path on the machine, unsorted. */
  files(): ReadonlyMap<string, readonly Diagnostic[]> {
    const all = new Map<string, Diagnostic[]>();
    for (const files of this.#by.values())
      for (const [file, items] of files)
        all.set(file, [...(all.get(file) ?? []), ...items]);
    return all;
  }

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

/** None without an error or a warning. */
export function statusCounts(
  list: readonly Diagnostic[],
): Pick<StatusBarFacts, "diagnostics"> {
  const count = (s: Diagnostic["severity"]) =>
    list.filter((d) => d.severity === s).length;
  const errors = count("error");
  const warnings = count("warning");
  if (errors + warnings === 0) return {};
  const said = SEVERITIES.flatMap((one) =>
    count(one) === 0 ? [] : [countedWords(SEVERITY_WORDS[one], count(one))],
  );
  return {
    diagnostics: {
      errors,
      warnings,
      detail: said.join("、"),
    },
  };
}
