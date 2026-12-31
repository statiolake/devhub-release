import type { ExtensionKey } from "./extensionKey.js";
import type { JsonObject } from "./jsonValue.js";
import type { LspClientFeature } from "./languageServerTable.js";
import type { SettingsTree } from "./workspaceSettings.js";

/**
 * A language server as a host runs it: `[editor.language_servers.<name>]`
 * (the `LanguageServerConfig`) or, a `toolchain` part's manifest.
 * `source` says which, so a server is named in its own words.
 */
export interface HostedServer {
  readonly name: string;
  readonly source:
    | { readonly kind: "settings" }
    | { readonly kind: "part"; readonly repository: ExtensionKey };
  /** The argv; the program is resolved where the host runs. */
  readonly command: readonly string[];
  /** Monaco language ids; `"*"` takes every language. */
  readonly languages: readonly string[];
  readonly rootMarkers: readonly string[];
  /** Started only under a root marker: no Workspace folder to fall back on. */
  readonly rootRequired: boolean;
  /** The features never asked of it: not advertised, nor requested, nor registered. */
  readonly disable: readonly LspClientFeature[];
  /**
   * Its defaults (a part's `servers[].settings`), the layer under
   * `HostConfiguration.workspaceSettings`.
   */
  readonly settings: SettingsTree;
  /**
   * A part's `servers[].initializationOptions`: the lowest layer of
   * `initOptionsSection`, or all of them without one.
   */
  readonly initOptions: JsonObject;
  /**
   * The section of the settings tree the server takes as its
   * `initializationOptions`: `""` the whole tree, absent none.
   */
  readonly initOptionsSection?: string;
  /** Set on top of the host's environment for this server alone. */
  readonly env?: { readonly [name: string]: string };
  /**
   * Why this server cannot run here: its package could not be installed or
   * delivered. The host never starts it and shows it `failed` with this.
   */
  readonly unavailable?: string;
  /**
   * The Workspace's folder is not trusted, so nothing that can run its code
   * starts there: why, and what starts it. The host does not start it, and its
   * documents are `untrusted`.
   */
  readonly untrusted?: string;
  /**
   * What of its package main is installing, and since when: the host does not
   * start it meanwhile.
   */
  readonly installing?: string;
  /**
   * How many words at the start of `command` are DevHub's own, as main
   * resolved them: a package DevHub installed and delivered (decision
   * 23: its file, after DevHub's Node or Python and `-I`), or `${node}`,
   * DevHub's own Node. Each, where it was sent, is judged at the spawn
   * (`host/program`) only for being in the Workspace's folder; every
   * word after them, and one a `resolveLaunch` moved, in full.
   */
  readonly delivered?: number;
  /**
   * The words of `command` that name a file of the extension DevHub
   * delivered (`${extension}/…`, a part's), by their text: judged, like
   * `delivered`'s, only for being in the Workspace's folder, wherever a
   * `resolveLaunch` put them.
   */
  readonly extensionWords?: readonly string[];
  /**
   * The boolean setting that gates its serving (the manifest's `enabledBy`), by
   * its full key, `<extension>.<setting>`.
   */
  readonly enabledBy?: string;
  /**
   * The manifest's `statusCommand`, as a binding names it
   * (`ext:<owner/repo>:<id>`).
   */
  readonly statusCommand?: string;
  /**
   * The extension (`owner/repo`) whose page the manifest's `statusPage` opens.
   * Never with `statusCommand`.
   */
  readonly statusPage?: ExtensionKey;
  /**
   * The words of `command` that named `${root}` (a part's), by index:
   * each is judged as a program would be, at the start too.
   */
  readonly rooted?: readonly number[];
}
