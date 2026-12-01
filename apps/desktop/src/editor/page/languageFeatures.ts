/**
 * The core's `LanguageFeatures` port over the extension hosts (X4): one per
 * engine, for the buffer its window shows, answered by `PageHosts`, which
 * merges the servers of every host (`hosts.ts`).
 */

import type { Diagnostic, LanguageFeatures } from "../core/languageFeatures";
import type { PageHosts } from "./hosts";

export function hostLanguageFeatures(
  hosts: PageHosts,
  buffer: number,
  /** The buffer's diagnostics: the servers' joined with the extensions' (`ExtensionDiagnostics`). */
  diagnostics: () => readonly Diagnostic[],
): LanguageFeatures {
  return {
    provides: (feature) =>
      hosts.provides(buffer, feature) ||
      (feature === "diagnostics" && diagnostics().length > 0),
    diagnostics,
    request: (feature, at) => hosts.request(buffer, feature, at),
    triggerCharacters: (feature) => hosts.triggerCharacters(buffer, feature),
  };
}
