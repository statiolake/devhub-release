/**
 * What an MCP server that a project file names is trusted as, as it is said to
 * a person. Another thing than a server a conversation speaks with
 * (`McpServer`, `conversation.ts`).
 */
import type { PackageEcosystem } from "./packageRunners.js";

/** A value that is a secret, or has one in it (`secretShapes.ts`). */
export interface HiddenValue {
  readonly hidden: true;
  /** A salted hash of it, so a changed secret still changes the identity. */
  readonly hash: string;
  /** It without the secrets in it, where there is more to it than those. */
  readonly shown?: string;
}

export type ShownOrHidden = string | HiddenValue;

export type McpResolution =
  | {
      readonly kind: "resolved";
      /** The exact version, or the image. */
      readonly version: string;
      /** npm's integrity, PyPI's sha256 of the release's files, or the image digest or id. */
      readonly digest: string;
      /** Where it was read: `npm view`, `pypi.org`, the local image, the spec itself. */
      readonly from: string;
    }
  | { readonly kind: "unresolved"; readonly reason: string };

export type McpFile =
  /** Symlinks resolved. */
  | { readonly kind: "hashed"; readonly path: string; readonly sha256: string }
  | {
      readonly kind: "unresolved";
      readonly path: string;
      readonly reason: string;
    };

/** By a package launcher (`packageRunners.ts`). */
export interface McpPackage {
  readonly launcher: string;
  readonly ecosystem: PackageEcosystem;
  /** As written: `@acme/docs@1.2.3`, `mcp-server-git==0.6.2`, `ghcr.io/acme/mcp:1`. */
  readonly spec: string;
  readonly name: string;
  /**
   * Whether the spec names one exact release (an exact version, an image
   * digest).
   */
  readonly pinned: boolean;
  readonly resolved: McpResolution;
}

export interface NamedShownOrHidden {
  readonly name: string;
  readonly value: ShownOrHidden;
}

interface FurtherIdentity {
  /** Each field of its file DevHub does not know, as it stands. */
  readonly also?: readonly NamedShownOrHidden[];
  /** Script files its configuration names (`node ./server.js`). */
  readonly files?: readonly McpFile[];
}

/** The CLI starts it and talks to it over its stdio. */
export interface McpProgramIdentity extends FurtherIdentity {
  readonly transport: "stdio";
  readonly command: ShownOrHidden;
  readonly args: readonly ShownOrHidden[];
  readonly cwd?: ShownOrHidden;
  readonly env: readonly NamedShownOrHidden[];
  readonly package?: McpPackage;
  /** For a local path or a command found on PATH. */
  readonly binary?: McpFile;
}

export interface McpAddressIdentity extends FurtherIdentity {
  readonly transport: "http";
  readonly url: ShownOrHidden;
  /** Every header value is hidden. */
  readonly headers: readonly (NamedShownOrHidden & {
    readonly value: HiddenValue;
  })[];
}

/**
 * Everything that decides what runs or where it connects, and nothing secret
 * (`main/trust/mcpIdentity.ts`).
 */
export type McpIdentity = McpProgramIdentity | McpAddressIdentity;

/** As found in a project file, by a CLI that would connect it at start. */
export interface ProjectMcpServer {
  readonly name: string;
  /** Absolute. */
  readonly file: string;
  readonly identity: McpIdentity;
}

export function shownValue(value: ShownOrHidden): string {
  return typeof value === "string" ? value : (value.shown ?? "‹hidden›");
}

export function wordsLine(words: readonly ShownOrHidden[]): string {
  return words.map(shownValue).join(" ");
}

/** In one line. */
export function identityTarget(identity: McpIdentity): string {
  return identity.transport === "http"
    ? shownValue(identity.url)
    : wordsLine([identity.command, ...identity.args]);
}
