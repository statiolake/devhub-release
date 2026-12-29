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
    | { readonly kind: "part"; readonly repository: string };
  /** The argv; the program is resolved where the host runs. */
  readonly command: readonly string[];
  /** Monaco language ids; `"*"` takes every language. */
  readonly languages: readonly string[];
  /**
   * The nearest ancestor holding one is the root; none: the Workspace's
   * folder. A marker with `*`, `?`, `[` or `{` is a glob matched against
   * each directory's entries (`*.csproj`).
   */
  readonly rootMarkers: readonly string[];
  /** Started only under a root marker: no Workspace folder to fall back on. */
  readonly rootRequired: boolean;
  /** The features never asked of it: not advertised, nor requested, nor registered. */
  readonly disable: readonly LspClientFeature[];
  /**
   * Its defaults (a part's `servers[].settings`; `{}` for a settings
   * server), under `HostConfiguration.workspaceSettings`;
   * together they answer `workspace/configuration`.
   */
  readonly settings: SettingsTree;
  /**
   * Its `initializationOptions`' defaults (a part's
   * `servers[].initializationOptions`; `{}` for a settings server): the
   * lowest layer of `initOptionsSection`, or all of them without one.
   */
  readonly initOptions: JsonObject;
  /**
   * The section of the settings tree the server takes
   * as its `initializationOptions`, over `initOptions`
   * (`init_options_section`; a part's `initOptionsSection`): `""` the whole
   * tree, absent none.
   */
  readonly initOptionsSection?: string;
  /**
   * Set on top of the host's environment for this server: a `${node}`
   * command's Node (`NodeProgram.environment`, Electron's
   * `ELECTRON_RUN_AS_NODE` on this Mac).
   */
  readonly env?: { readonly [name: string]: string };
  /**
   * Why this server cannot run here, said by main: a settings server whose
   * `package` could not be installed or delivered (`main/languageServers/`,
   * the package, target and what failed). The host never starts it and
   * shows it `failed` with this.
   */
  readonly unavailable?: string;
  /**
   * The Workspace's folder is not trusted, so nothing that can run its code
   * starts there: why, and what starts it. The host does not start it
   * (`untrusted` for its documents); main sends the servers again
   * (`host/servers`) when the trust changes.
   */
  readonly untrusted?: string;
  /**
   * Main is installing its package (`main/languageServers/`): what and
   * since when. The host does not start it; main sends the servers again
   * (`host/servers`) once the install has ended, either way.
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
   * A part's server: the boolean setting that gates its serving, by its
   * full key (`<extension>.<setting>`, from the manifest's `enabledBy`).
   * The page resolves it for each document (global, the document's
   * language, the buffer) and withholds the documents where it is
   * `false` (`doc/open`'s `withheld`, `doc/withheld`); the host serves a
   * document only to the servers not withheld from it.
   */
  readonly enabledBy?: string;
  /**
   * A part's server: the command its word in the Editor's status bar
   * runs when clicked, as a binding names it (`ext:<owner/repo>:<id>`,
   * from the manifest's `statusCommand`).
   */
  readonly statusCommand?: string;
  /**
   * A part's server: the extension (`owner/repo`) whose page a click on
   * its word opens in a card over the status bar, from the manifest's
   * `statusPage`. Never with `statusCommand`.
   */
  readonly statusPage?: string;
  /**
   * The words of `command` that named `${root}` (a part's), by index:
   * each is judged as a program would be, at the start too.
   */
  readonly rooted?: readonly number[];
}
