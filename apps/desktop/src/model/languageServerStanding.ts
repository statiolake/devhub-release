/**
 * How a language server stands: the words the hosts, the page's `:lsp info`
 * and the status item share.
 */

/** What a language server does for the person, to be named where there is none. */
export const SERVERS_GIVE = "補完、診断、定義へのジャンプ";

/**
 * How one server stands for one document: serving it, or why not
 * (`docs/language-servers.md`, "How a server stands for a document").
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
  readonly documents?: number;
  readonly restarts?: number;
}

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
  readonly ignored?: readonly UnheardNotification[];
}
