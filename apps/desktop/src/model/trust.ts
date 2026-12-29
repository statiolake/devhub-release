/**
 * Workspace trust: what the person can trust, what they trusted, and what they
 * are asked. Main decides (`main/trust/folderTrust.ts`); the pages show it.
 *
 * Every path here is exactly what is trusted, on exactly the machine named:
 * it is drawn as it is and never shortened, because "which folder did I just
 * trust" has to be answerable from the question itself.
 */

import type { AgentId, WorkspaceId } from "./ids.js";
import type { UsedOfMachine } from "./facts.js";
import type { MachineId } from "./machineId.js";
import type { McpIdentity, ProjectMcpServer } from "./mcpIdentity.js";
import { isWithin } from "./pathWithin.js";
import { placePath } from "./pathNames.js";

/** What trusting a folder does to what waits for it. */
export const STARTS_ONCE_TRUSTED = "信頼すると、すぐに起動します";

/** A folder nobody has trusted yet, as the status bar says it. */
export const UNTRUSTED_WORD = "未信頼";

/** The question's button that trusts what is chosen on it. */
export const TRUST_CHOSEN = "選択したものを信頼";

/** What the question of trust is called, on its sheet and wherever it is pointed at. */
export const TRUST_HEADING = "信頼を確認";

/**
 * Why a folder is asked about as itself rather than as the repository it
 * is in.
 *
 * - `not-a-repository`: git says it is in no repository.
 * - `untracked`: it is inside a repository, but the repository's `HEAD`
 *   does not have it (an untracked or ignored folder, or a repository with
 *   no commit yet): trusting the repository does not vouch for what nobody
 *   committed to it, so it is asked about on its own.
 * - `git-unavailable`: the machine has no git DevHub can run, so DevHub
 *   cannot tell; it asks about the folder alone, which is never more than
 *   was asked.
 */
export type TrustFolderReason =
  | "not-a-repository"
  | "untracked"
  | "git-unavailable";

/**
 * What one trust decision is about: a repository, one folder, or everything
 * under a folder.
 */
export type TrustUnit = { readonly machine: MachineId } & (
  | {
      readonly kind: "repository";
      /**
       * The repository's common git directory (`git rev-parse
       * --git-common-dir`), which every worktree of it shares: what the
       * decision is keyed by.
       */
      readonly commonDir: string;
      /**
       * Where the repository is, for a person to recognise: the main
       * worktree's folder, or the common directory itself for a bare
       * repository or a submodule's.
       */
      readonly worktree: string;
    }
  | {
      readonly kind: "folder";
      readonly path: string;
      readonly reason: TrustFolderReason;
    }
  /**
   * Every repository and folder whose real path (symlinks resolved) is
   * this folder or beneath it, on this machine only.
   */
  | {
      readonly kind: "parent";
      /** Real (symlinks resolved), absolute. */
      readonly path: string;
    }
);

/** Where a unit is, for a person: a repository's main worktree, or the folder. */
export function unitPath(unit: TrustUnit): string {
  return unit.kind === "repository" ? unit.worktree : unit.path;
}

/** The button that trusts `unit` itself. */
export const trustsUnit = (unit: TrustUnit): string =>
  `この${unitKind(unit)}を信頼`;

/** What a trusted MCP server is called, as `unitKind` calls a folder. */
export const MCP_SERVER_KIND = "MCP サーバー";

/** What a unit is, in one or two words. */
export function unitKind(unit: TrustUnit): string {
  switch (unit.kind) {
    case "repository":
      return "リポジトリ";
    case "folder":
      return "フォルダ";
    case "parent":
      return "フォルダ以下すべて";
  }
}

/**
 * What a unit is remembered by. Its path is the real one, as the machine told
 * it (`folderIdentity.ts`), and is compared as it is: settled as text
 * (`folderKey`), a path nobody was asked about could be found trusted.
 */
export function unitKey(unit: TrustUnit): string {
  switch (unit.kind) {
    case "repository":
      return `repository\0${unit.machine}\0${unit.commonDir}`;
    case "folder":
      return `folder\0${unit.machine}\0${unit.path}`;
    case "parent":
      return `parent\0${unit.machine}\0${unit.path}`;
  }
}

/** What a server is remembered by: `key` is its identity's (`mcpIdentity.ts`). */
export function serverId(machine: MachineId, key: string): string {
  return `server\0${machine}\0${key}`;
}

/**
 * Whether everything under `path` can be trusted at once: a folder by its
 * whole path, settled as `realpath` gives it, and never `/`, which would be
 * a whole machine.
 */
export function canBeParent(path: string): boolean {
  return path !== "/" && placePath(path) === path;
}

/** What is done in a folder once it is trusted. */
export interface TrustBecause {
  /** Absent where `reach` says all there is. */
  readonly purpose?: string;
  /** What that uses of the machine. */
  readonly reach: UsedOfMachine;
}

/**
 * What goes on once it is trusted: a dev container's build is asked about, an
 * Agent starts, the language servers and the extensions run on the folder's
 * settings files, or DevHub's git runs the programs the repository names.
 */
export type TrustWaits = "build" | "agent" | "editor" | "git";

/** One thing the trust sheet asks about. */
export type TrustItem =
  | (TrustPlace & {
      readonly kind: "unit";
      /** Identifies the checkbox: two Agents asking the same thing share one. */
      readonly key: string;
      /** The folder an Agent is starting in, or whose settings are to be read, which made this asked. */
      readonly folder: string;
      /**
       * The folders a "trust everything under" can name instead, nearest
       * first: `realFolder`'s ancestors, never `/`.
       */
      readonly ancestors: readonly string[];
      /** What is done there once it is trusted, when who asks says it: one of each who does. */
      readonly because?: readonly TrustBecause[];
    })
  | {
      readonly kind: "mcp-server";
      readonly key: string;
      readonly machine: MachineId;
      /** Its identity's (`mcpIdentity.ts`): `key` is the row's (`serverId`). */
      readonly identityKey: string;
      /** The folder an Agent is starting in. */
      readonly folder: string;
      readonly server: ProjectMcpServer;
      /**
       * What a server of this name in this file was last trusted as, when
       * that was something else. Absent: none was.
       */
      readonly was?: McpIdentity;
      /**
       * Whether a waiting Agent cannot start without it: its CLI cannot be
       * started on only some of its servers. Otherwise an unchecked server
       * is left out of that start, and the Agent starts without it.
       */
      readonly required: boolean;
    };

/** Who asks for trust, by the name the person knows it by, and what waits for it: an Agent's start says which Agent. */
export type TrustAsker = { readonly name: string } & (
  | { readonly waits: "agent"; readonly agentId: AgentId }
  | { readonly waits: Exclude<TrustWaits, "agent"> }
);

/** One row of the trust sheet. */
export interface TrustEntry {
  readonly item: TrustItem;
  /** Who is waiting on it: the Agents, the Editor, or a build; and for what. */
  readonly requesters: readonly TrustAsker[];
}

/**
 * One checked row of the sheet's answer. `parent`, for a repository or folder
 * row: trust everything under that folder (one of the row's `ancestors`)
 * instead of the row alone.
 */
export interface CheckedTrust {
  readonly key: string;
  readonly parent?: string;
}

/** A decision about what an Agent runs with on a machine (`main/trust/folderTrust.ts`). */
export type TrustGrant =
  | {
      readonly kind: "unit";
      /** What revoking it names. */
      readonly id: string;
      readonly unit: TrustUnit;
      /**
       * DevHub's own folders the person was told are in it as they trusted
       * it (`main/trust/ownFolders.ts`): an Agent that can change others
       * is asked about again.
       */
      readonly told?: readonly string[];
      /** ISO 8601; null for a decision kept from before DevHub recorded when. */
      readonly grantedAt: string | null;
    }
  | {
      readonly kind: "mcp-server";
      /** What revoking it names (`serverId`). */
      readonly id: string;
      readonly machine: MachineId;
      /** Its identity's (`mcpIdentity.ts`). */
      readonly key: string;
      /** The name and file it was approved under. */
      readonly server: ProjectMcpServer;
      readonly grantedAt: string | null;
    };

/**
 * The parent grants that cover what is at `path` (real: symlinks resolved) on
 * `machine`, nearest first: everything at or under their folder, there alone.
 */
export function coveringParents(
  grants: readonly TrustGrant[],
  machine: MachineId,
  path: string,
): readonly (TrustGrant & { kind: "unit" })[] {
  return grants
    .filter((grant) => grant.kind === "unit")
    .filter(
      ({ unit }) =>
        unit.kind === "parent" &&
        unit.machine === machine &&
        isWithin(path, unit.path),
    )
    .sort((a, b) => unitPath(b.unit).length - unitPath(a.unit).length);
}

/** What trusting a folder trusts. */
export interface TrustPlace {
  /** What trusting it would trust: its repository, or itself. */
  readonly unit: TrustUnit;
  /** The folder with its symlinks resolved: what a parent grant is matched by. */
  readonly realFolder: string;
}

/** What a Workspace goes without, for want of a folder's trust: one of `files`, `servers` and `extensions` at least. */
export interface UntrustedFolder {
  readonly workspace: WorkspaceId;
  readonly folder: string;
  /** It is the Workspace's own; else another repository's, which a file open there is in (`servers` alone wait for it). */
  readonly own: boolean;
  /** Its own settings files that are there and not read (`SettingsLayer.fileName`). */
  readonly files: readonly string[];
  /** The language servers a document of it wanted that do not start, by name. */
  readonly servers: readonly string[];
  /** The extensions whose part there does not start, by their titles. */
  readonly extensions: readonly string[];
  /** What to trust for them; or why that cannot be told. */
  readonly trust: TrustPlace | { readonly unknown: string };
}

/** The machine a decision, or a question, about trust is about. */
export function trustMachine(of: TrustItem | TrustGrant): MachineId {
  return of.kind === "unit" ? of.unit.machine : of.machine;
}
