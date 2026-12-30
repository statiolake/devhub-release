import type { Brand } from "./brand.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import {
  type MachineId,
  machinePlace,
  sshHostOf,
  type MachineFolder,
  type OnMachine,
} from "./machineId.js";
import { placePath, stripSlashes, isAbsolutePath } from "./pathNames.js";
import { isWithin } from "./pathWithin.js";

export type WorkspaceRoot = Brand<string, "WorkspaceRoot">;

export type RemoteIdentity = Brand<string, "RemoteIdentity">;

export type SshHost = Brand<string, "SshHost">;

/** A `..` that would escape `/` is refused rather than clamped. */
export function workspaceRoot(path: string): WorkspaceRoot {
  const root = placePath(path);
  if (root === undefined) throw invalid(DomainErrorCode.InvalidPath);
  return root as WorkspaceRoot;
}

/**
 * A path as a person writes it: under their home directory, `~`.
 *
 * It is a rendering and never an identity. Nothing reads it back, because a `~`
 * that came back the other way would be this machine's home standing in for
 * whichever machine's home wrote it.
 *
 * `home` is that of the machine the path is on, so the caller says whose it is,
 * and a page never guesses.
 *
 * `/` is not a home: a machine that answered it would otherwise turn every
 * absolute path on it into `~`-something, which is the one wrong answer that
 * looks like a right one.
 */
export function abbreviateHome(path: string, home: string | undefined): string {
  if (home === undefined || home === "/" || !isAbsolutePath(home)) return path;
  const at = stripSlashes(home);
  return isWithin(path, at) ? `~${path.slice(at.length)}` : path;
}

/** Nearest first. */
export function rootParentComponents(root: WorkspaceRoot): string[] {
  return root.split("/").filter(Boolean).slice(0, -1).reverse();
}

/**
 * The machine an SSH Workspace's folder is on: a `Host` alias out of
 * `~/.ssh/config` or `user@hostname`, optionally with `:port`. DevHub does not
 * resolve it, look it up, or check that it is reachable: the alias is the
 * person's word for the machine, and expanding it here would mean DevHub and
 * `ssh` could disagree about which machine that is.
 *
 * What is rejected is only what cannot be told from the rest of a typed
 * `<host>:/<path>`, and a name that begins with `-`, which `ssh` would read as
 * an option.
 */
export function sshHost(raw: string): SshHost {
  const trimmed = raw.trim();
  if (
    !/^(?!-)[A-Za-z0-9._~%-]+(?:@[A-Za-z0-9._~%[\]-]+)?(?::[0-9]+)?$/.test(
      trimmed,
    )
  ) {
    throw invalid(DomainErrorCode.InvalidHost);
  }
  return trimmed as SshHost;
}

/**
 * Where a Workspace's folder is. A path alone does not say which folder it is,
 * so the machine is in it, and what tells two apart is `locationKey`.
 */
export type WorkspaceLocation =
  | { readonly kind: "local"; readonly path: WorkspaceRoot }
  | {
      readonly kind: "ssh";
      readonly host: SshHost;
      readonly path: WorkspaceRoot;
    };

export function locationOnMachine(
  id: MachineId,
  path: WorkspaceRoot,
): WorkspaceLocation {
  const host = sshHostOf(id);
  return host === undefined
    ? { kind: "local", path }
    : { kind: "ssh", host: sshHost(host), path };
}

/** Before any of it has been validated. */
export type RequestedLocation = OnMachine & { readonly path: string };

/**
 * Another folder on the same machine as `location`. A switch, so that a kind
 * added later is a compile error here, rather than a call site that keeps
 * compiling while dropping which machine it was.
 */
export function requestedAtPath(
  location: RequestedLocation,
  path: string,
): RequestedLocation {
  switch (location.kind) {
    case "local":
      return { kind: "local", path };
    case "ssh":
      return { kind: "ssh", host: location.host, path };
  }
}

/**
 * `path` as somebody wrote it (`~/src`): to be resolved there before it is a
 * location.
 */
export function requestedOnMachine(
  id: MachineId,
  path: string,
): RequestedLocation {
  return { ...machinePlace(id), path };
}

/** The one way a `WorkspaceLocation` is made. */
export function workspaceLocation(
  requested: RequestedLocation,
): WorkspaceLocation {
  switch (requested.kind) {
    case "local":
      return { kind: "local", path: workspaceRoot(requested.path) };
    case "ssh":
      return {
        kind: "ssh",
        host: sshHost(requested.host),
        path: workspaceRoot(requested.path),
      };
  }
}

/**
 * What makes two Workspaces the same Workspace: a local folder's key is its
 * canonical path, so that it can be compared with a path git handed over, such
 * as a main worktree.
 *
 * Where the editor is attached plays no part: a folder opened in its dev
 * container is still that folder.
 *
 * The path is settled first (`placePath`), so a folder is found however it was
 * written; one that says no folder is its own text, which no Workspace has.
 * Files are kept under this key (`model/draft.ts`): it is never spelled anew.
 */
export function locationKey(
  location: WorkspaceLocation | RequestedLocation,
): string {
  const path = placePath(location.path) ?? location.path;
  switch (location.kind) {
    case "local":
      return path;
    case "ssh":
      return `ssh://${location.host}${path}`;
  }
}

export function folderKey(machine: MachineId, folder: string): string {
  return locationKey(requestedOnMachine(machine, folder));
}

/** Of its own machine, where the asker cannot say which. */
export function isAt(
  one: MachineFolder,
  machine: MachineId | undefined,
  folder: string,
): boolean {
  return (
    folderKey(machine ?? one.machine, folder) ===
    folderKey(one.machine, one.root)
  );
}

/**
 * The one way it is told which of these (the open Workspaces, a task's
 * worktrees) is there.
 */
export function workspaceAt<W extends MachineFolder>(
  these: readonly W[],
  { machine, root }: MachineFolder,
): W | undefined {
  return these.find((one) => isAt(one, machine, root));
}

/** For a person: what `scp` writes and what they typed. */
export function locationLabel(
  location: WorkspaceLocation | RequestedLocation,
): string {
  switch (location.kind) {
    case "local":
      return location.path;
    case "ssh":
      return `${location.host}:${location.path}`;
  }
}

/** Beside a name or as a row. */
export function sshHostWords(host: string): string {
  return `SSH: ${host}`;
}

/** For a page, by the place it has; main asks its `machine` (`isThisMachine`). */
export function onThisMac(workspace: {
  readonly location: { readonly kind: WorkspaceLocation["kind"] };
}): boolean {
  return workspace.location.kind === "local";
}
