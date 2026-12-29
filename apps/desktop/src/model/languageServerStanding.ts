/**
 * How a language server stands: the words the hosts, the page's `:lsp info`
 * and the status item share.
 */

/** What a language server does for the person, to be named where there is none. */
export const SERVERS_GIVE = "補完、診断、定義へのジャンプ";

/**
 * How one server stands for one document: serving it, or why not. The
 * host decides it where it decides to serve (`LspClient`'s placement), so
 * what `:lsp info` and the status item say is what happened.
 *
 * - `running`, `starting`, `stopping`: its instance for the document's
 *   root, in that state (`reason`, when running, what it has switched off:
 *   `disable`).
 * - `stopped`: by `:lsp stop`, or its Workspace inactive (`host/suspend`).
 * - `failed`: it could not start, or died past the restart rule; or main
 *   could not make it (`unavailable`: a package, a program not trusted).
 * - `installing`: main is installing its package.
 * - `untrusted`: the folder it would start for is not trusted, so it is not
 *   started: the Workspace's, or (`folder`) another repository's that the
 *   document is in. It starts by itself once that is trusted.
 * - `off`: withheld from the document by its `enabledBy` setting, or by its
 *   part (`serving: false`).
 * - `none`: not given the document: no root (`root_required`), the file in
 *   no mount of the container, the same path open in another Workspace.
 */
export type ServerStanding =
  | "running"
  | "starting"
  | "stopping"
  | "stopped"
  | "failed"
  | "installing"
  | "untrusted"
  | "off"
  | "none";

/** One server as it stands for one document. */
export interface LspStanding {
  readonly name: string;
  readonly state: ServerStanding;
  /** Why it is not serving the document; what a running one has switched off. */
  readonly reason?: string;
  /** A `starting` one has taken so long that the person may want to act (`reason`). */
  readonly late?: true;
  /** Whose trust an `untrusted` one waits for, when it is not the Workspace's own folder (`ProgramRefused`). */
  readonly folder?: string;
  readonly root?: string;
  readonly pid?: number;
  /** How many documents its instance has. */
  readonly documents?: number;
  readonly restarts?: number;
}

/** Whether a server is one for documents of `language`: it names it, or every one (`*`). */
export function takesLanguage(
  server: { readonly languages: readonly string[] },
  language: string,
): boolean {
  return server.languages.includes(language) || server.languages.includes("*");
}

/** A notification of a language server its part deliberately does not hear, and why. */
export interface UnheardNotification {
  readonly method: string;
  readonly reason: string;
}

/** What a server is declared by, and what of it is let pass: as its host says it, and as `:lsp info` lists it. */
export interface ServerDeclared {
  /** Where it is declared: `settings` (`[editor.language_servers]`), else its extension's repository. */
  readonly from?: string;
  /**
   * The notifications its part deliberately does not hear, each with why
   * (`languages.ignoreNotifications`): no anomaly, listed by `:lsp info`.
   */
  readonly ignored?: readonly UnheardNotification[];
}
