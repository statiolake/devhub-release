/**
 * What an MCP server that a project file names is trusted as, and how that is
 * said to a person: on the trust question, in Settings and in a notice.
 * Another thing than a server a conversation speaks with (`McpServer`,
 * `conversation.ts`).
 */
import type { PackageEcosystem } from "./packageRunners.js";

/** A value DevHub does not keep or show, or not all of it: it is a secret, or one is in it (`secretShapes.ts`). */
export interface HiddenValue {
  readonly hidden: true;
  /** A salted hash of it, so a changed secret still changes the identity. */
  readonly hash: string;
  /** It without the secrets in it, where there is more to it than those. */
  readonly shown?: string;
}

/** A value of a server's configuration, as far as it may be shown. */
export type ShownOrHidden = string | HiddenValue;

/** What a package launcher's package resolved to, or why it could not be told. */
export type McpResolution =
  | {
      readonly kind: "resolved";
      /** The exact version, or the image, that runs. */
      readonly version: string;
      /** npm's integrity, PyPI's sha256 of the release's files, or the image digest or id. */
      readonly digest: string;
      /** Where it was read: `npm view`, `pypi.org`, the local image, the spec itself. */
      readonly from: string;
    }
  | { readonly kind: "unresolved"; readonly reason: string };

/** A file whose contents are part of a server's identity. */
export type McpFile =
  /** `path` is the real one (symlinks resolved). */
  | { readonly kind: "hashed"; readonly path: string; readonly sha256: string }
  | {
      readonly kind: "unresolved";
      readonly path: string;
      readonly reason: string;
    };

/** A package launcher (`packageRunners.ts`): the package it runs, and what that is. */
export interface McpPackage {
  readonly launcher: string;
  readonly ecosystem: PackageEcosystem;
  /** As written: `@acme/docs@1.2.3`, `mcp-server-git==0.6.2`, `ghcr.io/acme/mcp:1`. */
  readonly spec: string;
  readonly name: string;
  /**
   * Whether the spec names one exact release (an exact version, an image
   * digest). An unpinned one is trusted as what it resolves to now, and
   * asked about again when that changes.
   */
  readonly pinned: boolean;
  readonly resolved: McpResolution;
}

/** A variable or a field by its name, with its value or its digest. */
export interface NamedShownOrHidden {
  readonly name: string;
  readonly value: ShownOrHidden;
}

/** What is so of a server however it is talked to. */
interface FurtherIdentity {
  /** What else its file says of it: each field DevHub does not know, as it stands. */
  readonly also?: readonly NamedShownOrHidden[];
  /** Script files its configuration names (`node ./server.js`). */
  readonly files?: readonly McpFile[];
}

/** A program the CLI starts and talks to over its stdio. */
export interface McpProgramIdentity extends FurtherIdentity {
  readonly transport: "stdio";
  /** As written. */
  readonly command: ShownOrHidden;
  readonly args: readonly ShownOrHidden[];
  readonly cwd?: ShownOrHidden;
  /** Its environment as the configuration gives it. */
  readonly env: readonly NamedShownOrHidden[];
  readonly package?: McpPackage;
  /** The program run, for a local path or a command found on PATH. */
  readonly binary?: McpFile;
}

/** A server that runs elsewhere, connected to over HTTP. */
export interface McpAddressIdentity extends FurtherIdentity {
  readonly transport: "http";
  /** Where it connects. */
  readonly url: ShownOrHidden;
  /** Header names; every header value is hidden. */
  readonly headers: readonly (NamedShownOrHidden & {
    readonly value: HiddenValue;
  })[];
}

/**
 * What one MCP server is trusted as: everything that decides what runs or
 * where it connects, and nothing secret.
 */
export type McpIdentity = McpProgramIdentity | McpAddressIdentity;

/** One MCP server a CLI would connect at start, as found in a project file. */
export interface ProjectMcpServer {
  readonly name: string;
  /** The file that names it: absolute. */
  readonly file: string;
  readonly identity: McpIdentity;
}

/** What is shown of a value: it, what of it is no secret, or that it is hidden. */
export function shownValue(value: ShownOrHidden): string {
  return typeof value === "string" ? value : (value.shown ?? "‹hidden›");
}

export function wordsLine(words: readonly ShownOrHidden[]): string {
  return words.map(shownValue).join(" ");
}

/** What a server runs or connects to, in one line. */
export function identityTarget(identity: McpIdentity): string {
  return identity.transport === "http"
    ? shownValue(identity.url)
    : wordsLine([identity.command, ...identity.args]);
}
