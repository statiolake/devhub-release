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

/**
 * Canonical Workspace Root: the duplicate-prevention key. A `..` that would
 * escape `/` is refused rather than clamped (`placePath`).
 */
export function workspaceRoot(path: string): WorkspaceRoot {
  const root = placePath(path);
  if (root === undefined) throw invalid(DomainErrorCode.InvalidPath);
  return root as WorkspaceRoot;
}

/**
 * A path as a person writes it: under their home directory, `~`.
 *
 * It is a rendering and never an identity. The canonical root is what tells two
 * Workspaces apart, what keys a session, what git is run in and what the CLI is
 * given; this is what a row shows a person who already knows where they live.
 * Nothing reads it back — there is no inverse here — because a `~` that came
 * back the other way would be this machine's home standing in for whichever
 * machine's home wrote it.
 *
 * Which home, is the whole reason this takes one rather than reading it. A
 * Workspace on another machine has its folder under *that* machine's home, and
 * a NAS whose `$HOME` is `/volume1/home/x` shares no prefix with this Mac's.
 * So the caller — main, which is the only thing that can ask a machine anything
 * — says whose home it is, and a page never guesses.
 *
 * `/` is not a home. A machine that answered it would otherwise turn every
 * absolute path on it into `~`-something, which is the one wrong answer that
 * looks like a right one.
 */
export function abbreviateHome(path: string, home: string | undefined): string {
  if (home === undefined || home === "/" || !isAbsolutePath(home)) return path;
  const at = stripSlashes(home);
  return isWithin(path, at) ? `~${path.slice(at.length)}` : path;
}

/** Parent directory names, nearest first — the disambiguation source. */
export function rootParentComponents(root: WorkspaceRoot): string[] {
  return root.split("/").filter(Boolean).slice(0, -1).reverse();
}

/**
 * The machine an SSH Workspace's folder is on, named the way `ssh` names it.
 *
 * Either a `Host` alias out of `~/.ssh/config` or `user@hostname`, optionally
 * with `:port` — which is the whole of what `ssh` itself accepts as a
 * destination.
 * DevHub does not resolve it, look it up, or check that it is reachable: the
 * alias is the person's word for the machine, and expanding it here would mean
 * DevHub and `ssh` could disagree about which machine that is.
 *
 * What is rejected is only what cannot be told from the rest of a typed
 * `<host>:/<path>`: a slash, whitespace or a control character. And a name that
 * begins with `-`, which no machine has: `ssh` would read it as an option.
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
 * Where a Workspace's folder is.
 *
 * A path alone does not say which folder it is: `/src/api` on two hosts is two
 * Workspaces, and `/src/api` here is a third. So the place is one value with
 * the machine in it, and identity is `locationKey`, not the path: is it a
 * duplicate, which window is showing it, which group does it order into are
 * all asked of the key. A local folder's key *is* its path.
 *
 * There is no `kind: "unknown"`.
 */
export type WorkspaceLocation =
  | { readonly kind: "local"; readonly path: WorkspaceRoot }
  | {
      readonly kind: "ssh";
      readonly host: SshHost;
      readonly path: WorkspaceRoot;
    };

/**
 * A path on a machine, as a `WorkspaceLocation`: what a caller handed a
 * machine and a path — the `devhub` command on a host, above all — says where
 * that is with.
 */
export function locationOnMachine(
  id: MachineId,
  path: WorkspaceRoot,
): WorkspaceLocation {
  const host = sshHostOf(id);
  return host === undefined
    ? { kind: "local", path }
    : { kind: "ssh", host: sshHost(host), path };
}

/** What a caller says about a place, before any of it has been validated. */
export type RequestedLocation = OnMachine & { readonly path: string };

/**
 * Another folder on the same machine as `location`: every field that says
 * *which machine* is carried over and only the path changes. A switch, so
 * that a kind added later is a compile error here, rather than a call site
 * that keeps compiling while dropping which machine it was.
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
 * `path` as somebody wrote it (`~/src`), on a machine: to be resolved there
 * before it is a location.
 */
export function requestedOnMachine(
  id: MachineId,
  path: string,
): RequestedLocation {
  return { ...machinePlace(id), path };
}

/**
 * The one way a `WorkspaceLocation` is made.
 *
 * One constructor rather than one per kind, because the thing that must not
 * drift is the *set* of kinds: a second constructor is a second place to forget
 * when a third kind arrives, and the exhaustive switch that would have caught
 * it is in here.
 */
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
 * What makes two Workspaces the same Workspace.
 *
 * A local folder's key is its canonical path, unchanged, so every comparison
 * that predates SSH keeps the answer it had — including the ones that compare a
 * key against a path git handed over, such as a main worktree.
 *
 * Where the editor is attached plays no part: a folder opened in its dev
 * container is still that folder, and a window on the container is filed
 * under this key like any other window on it.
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

/** `locationKey` of a folder on a machine. */
export function folderKey(machine: MachineId, folder: string): string {
  return locationKey(requestedOnMachine(machine, folder));
}

/** Whether `one` is on `folder` of `machine`; of its own machine, where the asker cannot say which. */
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

/** Which of these (the open Workspaces, a task's worktrees) is on `place`: the one way that is told. */
export function workspaceAt<W extends MachineFolder>(
  these: readonly W[],
  { machine, root }: MachineFolder,
): W | undefined {
  return these.find((one) => isAt(one, machine, root));
}

/**
 * The place, spelled out for a person: the path, with the machine in front of
 * it when the machine is not this one.
 *
 * `host:path` rather than the key's `ssh://host/path`, because this is read and
 * the key is compared. It is what `scp` writes and what the person typed.
 */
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

/** How the machine `host` is said beside a name or as a row. */
export function sshHostWords(host: string): string {
  return `SSH: ${host}`;
}

/** Whether a Workspace's folder is on this Mac, by its place as a page has it; main asks its `machine` (`isThisMachine`). */
export function onThisMac(workspace: {
  readonly location: { readonly kind: WorkspaceLocation["kind"] };
}): boolean {
  return workspace.location.kind === "local";
}
