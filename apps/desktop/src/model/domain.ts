import { checkedMeta, NO_META, withMeta, type AgentMeta } from "./agentMeta.js";
import type {
  PermissionAsk,
  PromptCache,
  QuestionAsk,
  SessionRuns,
  TurnOutcome,
} from "./conversation.js";
import { TerminalPanes } from "./terminalActivity.js";
import { isFollowedKind } from "./sessionNames.js";

/**
 * Pure DevHub domain values and lifecycle rules.
 *
 * A port of `crates/devhub-app-core/src/domain.rs`. It has no Electron, no
 * filesystem and no process dependency: adapters hand validated values across
 * this seam, and identity, ownership and lifecycle invariants live here.
 *
 * Rust's newtypes become branded strings. The brand is what makes a
 * `WorkspaceId` refuse to be an `AgentId` at compile time; the runtime value
 * stays a plain string, so it is still a `Map` key and still serialises to the
 * wire without a conversion step.
 */

export enum DomainErrorCode {
  InvalidId = "INVALID_ID",
  InvalidPath = "INVALID_PATH",
  InvalidHost = "INVALID_HOST",
  InvalidRemote = "INVALID_REMOTE",
  InvalidDisplayName = "INVALID_DISPLAY_NAME",
  InvalidOrdinal = "INVALID_ORDINAL",
  OrdinalExhausted = "ORDINAL_EXHAUSTED",
  InvalidBusyCount = "INVALID_BUSY_COUNT",
  DuplicateWorkspace = "DUPLICATE_WORKSPACE",
  DuplicateWorkspaceRoot = "DUPLICATE_WORKSPACE_ROOT",
  DuplicateAgent = "DUPLICATE_AGENT",
  UnknownRepository = "UNKNOWN_REPOSITORY",
  RepositoryIdentityConflict = "REPOSITORY_IDENTITY_CONFLICT",
  RepositoryRemoteConflict = "REPOSITORY_REMOTE_CONFLICT",
  UnknownWorkspace = "UNKNOWN_WORKSPACE",
  UnknownAgent = "UNKNOWN_AGENT",
  WorkspaceUnavailable = "WORKSPACE_UNAVAILABLE",
  WorkspaceNotClean = "WORKSPACE_NOT_CLEAN",
  ScratchCannotClose = "SCRATCH_CANNOT_CLOSE",
  OrchestratorCannotClose = "ORCHESTRATOR_CANNOT_CLOSE",
  InvalidProfile = "INVALID_PROFILE",
  AgentWorkspaceMismatch = "AGENT_WORKSPACE_MISMATCH",
  WorkspaceNotUnavailable = "WORKSPACE_NOT_UNAVAILABLE",
  InvalidAgentControlTransition = "INVALID_AGENT_CONTROL_TRANSITION",
  WorkspaceHasLiveAgents = "WORKSPACE_HAS_LIVE_AGENTS",
  WorkspaceClosing = "WORKSPACE_CLOSING",
  WorkspaceClosingFailed = "WORKSPACE_CLOSING_FAILED",
  InvalidSidebarWidth = "INVALID_SIDEBAR_WIDTH",
  InvalidSplitRatio = "INVALID_SPLIT_RATIO",
  InvalidTerminalZoom = "INVALID_TERMINAL_ZOOM",
  InvalidSmartButtonsOffset = "INVALID_SMART_BUTTONS_OFFSET",
  InvalidMetadata = "INVALID_METADATA",
  InvalidContainer = "INVALID_CONTAINER",
  /** A terminal Agent put under the orchestrator's management (`Agent.setManaged`). */
  TerminalAgentUnmanageable = "TERMINAL_AGENT_UNMANAGEABLE",
}

/**
 * A domain operation failure. The code is stable; no provider or user content
 * is ever stored on it.
 */
export class DomainError extends Error {
  constructor(readonly code: DomainErrorCode) {
    super(code);
    this.name = "DomainError";
  }
}

function invalid(code: DomainErrorCode): DomainError {
  return new DomainError(code);
}

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type WorkspaceId = Brand<string, "WorkspaceId">;
export type RepositoryId = Brand<string, "RepositoryId">;
export type AgentId = Brand<string, "AgentId">;
export type AgentProfileId = Brand<string, "AgentProfileId">;
export type WorkspaceRoot = Brand<string, "WorkspaceRoot">;
export type DisplayPath = Brand<string, "DisplayPath">;
export type RemoteIdentity = Brand<string, "RemoteIdentity">;
export type SshHost = Brand<string, "SshHost">;

export function isCanonicalUuid(raw: string): boolean {
  return (
    raw.length === 36 &&
    raw === raw.toLowerCase() &&
    [...raw].every((character, index) =>
      index === 8 || index === 13 || index === 18 || index === 23
        ? character === "-"
        : /[0-9a-f]/.test(character),
    )
  );
}

function uuidId<T extends string>(raw: string): Brand<string, T> {
  if (!isCanonicalUuid(raw)) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw as Brand<string, T>;
}

export const workspaceId = (raw: string): WorkspaceId =>
  uuidId<"WorkspaceId">(raw);
export const repositoryId = (raw: string): RepositoryId =>
  uuidId<"RepositoryId">(raw);
export const agentId = (raw: string): AgentId => uuidId<"AgentId">(raw);

export function isSlug(raw: string): boolean {
  return /^[a-z][a-z0-9_-]{0,63}$/.test(raw);
}

/** A validated configuration identifier, distinct from a runtime UUID. */
export function agentProfileId(raw: string): AgentProfileId {
  if (!isSlug(raw)) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw as AgentProfileId;
}

/**
 * An earlier session of an Agent's CLI, by the id the CLI gave it — Claude's
 * session id, Codex's thread id — to be resumed. It goes onto a command line
 * as one argument of its own, so one that could read as an option or carry a
 * NUL is refused here.
 */
export function sessionId(raw: unknown): string {
  if (
    typeof raw !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw)
  ) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw;
}

/**
 * Lexical normalisation, exactly as the Rust did it: `.` drops out, `..` pops,
 * and a `..` that would escape the root is rejected rather than clamped.
 */
function normalizeAbsolutePath(path: string): string {
  if (path.length === 0 || path.includes("\0") || !path.startsWith("/")) {
    throw invalid(DomainErrorCode.InvalidPath);
  }
  const parts: string[] = [];
  for (const component of path.split("/")) {
    if (component === "" || component === ".") {
      continue;
    }
    if (component === "..") {
      if (parts.pop() === undefined) {
        throw invalid(DomainErrorCode.InvalidPath);
      }
      continue;
    }
    parts.push(component);
  }
  return `/${parts.join("/")}`;
}

/** Canonical Workspace Root: the duplicate-prevention key. */
export function workspaceRoot(path: string): WorkspaceRoot {
  return normalizeAbsolutePath(path) as WorkspaceRoot;
}

/** A path the user picked, expanded and canonicalised by the adapter first. */
export function displayPath(path: string): DisplayPath {
  return normalizeAbsolutePath(path) as DisplayPath;
}

export function rootBasename(root: WorkspaceRoot): string {
  const name = root.split("/").filter(Boolean).at(-1);
  return name && name.length > 0 ? name : "/";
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
  if (home === undefined || home === "/" || !home.startsWith("/")) return path;
  const trimmed = home.endsWith("/") ? home.slice(0, -1) : home;
  if (path === trimmed) return "~";
  return path.startsWith(`${trimmed}/`)
    ? `~${path.slice(trimmed.length)}`
    : path;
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
 * destination, and therefore the whole of what Open Remote - SSH can resolve.
 * DevHub does not resolve it, look it up, or check that it is reachable: the
 * alias is the person's word for the machine, and expanding it here would mean
 * DevHub and `ssh` could disagree about which machine that is.
 *
 * What is rejected is only what cannot survive being an authority in
 * `vscode-remote://ssh-remote+<host>/<path>`: a slash, whitespace, or a control
 * character would silently re-parse into a different URI.
 */
export function sshHost(raw: string): SshHost {
  const trimmed = raw.trim();
  if (
    !/^[A-Za-z0-9._~%-]+(?:@[A-Za-z0-9._~%[\]-]+)?(?::[0-9]+)?$/.test(trimmed)
  ) {
    throw invalid(DomainErrorCode.InvalidHost);
  }
  return trimmed as SshHost;
}

/**
 * Where a Workspace's folder is.
 *
 * A Workspace used to be a local directory and nothing else, so its root was
 * both "the folder" and "which folder, out of all the folders there are". Once
 * a folder can be on another machine those are two different facts: `/src/api`
 * on two hosts is two Workspaces, and `/src/api` here is a third.
 *
 * So the place is one value with the machine in it, and identity is
 * `locationKey`, not the path. Every question that used to be asked of the path
 * — is it a duplicate, which window is showing it, which group does it order
 * into — is asked of the key instead, and gets the same answer as before for a
 * local folder because a local folder's key *is* its path.
 *
 * There is still no `kind: "unknown"`.
 */
export type WorkspaceLocation =
  | { readonly kind: "local"; readonly path: WorkspaceRoot }
  | {
      readonly kind: "ssh";
      readonly host: SshHost;
      readonly path: WorkspaceRoot;
    };

/**
 * Which machine, as a key.
 *
 * `local`, or `ssh:<host>`. It is what a per-host cache is filed under, what a
 * metrics reading is named by, and what a terminal target carries — so it is a
 * string rather than an object: two runtimes with the same id are the same
 * machine, and that has to be a comparison rather than a convention.
 *
 * It is in the model and not beside `Runtime` because the model is where a
 * location is, and this is a location with everything but the machine taken
 * off. `main/runtime/runtime.ts` re-exports it, beside the implementations
 * that answer for a machine.
 */
export type RuntimeId = "local" | `ssh:${string}`;

/** What a caller says about a place, before any of it has been validated. */
export type RequestedLocation =
  | { readonly kind: "local"; readonly path: string }
  | { readonly kind: "ssh"; readonly host: string; readonly path: string };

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
 * The same machine, a different folder on it.
 *
 * Re-pointing a Workspace at another folder cannot move it to another
 * computer, so every field that says *which machine* is carried over and only
 * the path changes. It is a switch here rather than a ternary at the call site
 * so that a kind added later is a compile error here rather than a call site
 * that keeps compiling while quietly dropping which machine it was.
 */
export function relocatedOnSameMachine(
  location: WorkspaceLocation,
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
 * What makes two Workspaces the same Workspace.
 *
 * A local folder's key is its canonical path, unchanged, so every comparison
 * that predates SSH keeps the answer it had — including the ones that compare a
 * key against a path git handed over, such as a main worktree.
 *
 * Where the editor is attached plays no part: a folder opened in its dev
 * container is still that folder, and a window on the container is filed
 * under this key like any other window on it.
 */
export function locationKey(location: WorkspaceLocation): string {
  switch (location.kind) {
    case "local":
      return location.path;
    case "ssh":
      return `ssh://${location.host}${location.path}`;
  }
}

/**
 * How a Workspace names its container: by what survives a rebuild, never by
 * Docker's id (`docs/container-workspaces.md`, "The attachment").
 *
 * - `name`: Docker's name (`docker ps --filter name=^/<name>$`);
 * - `compose`: a Compose service's container, by the labels
 *   `com.docker.compose.project` and `com.docker.compose.service`;
 * - `devcontainer`: the Workspace's folder's dev container, by the labels
 *   `devcontainer.local_folder` (the folder) and `devcontainer.config_file`
 *   (this, an absolute path on the machine).
 */
export type ContainerRef =
  | { readonly by: "name"; readonly name: string }
  | {
      readonly by: "compose";
      readonly project: string;
      readonly service: string;
    }
  | { readonly by: "devcontainer"; readonly configFile: string };

/**
 * A container attached to a Workspace as its toolchain
 * (`docs/container-workspaces.md`). The Workspace stays its folder on its
 * machine (`location`, `locationKey` unchanged); this says where its
 * language servers, `:!` and builds run.
 */
export interface ContainerAttachment {
  readonly ref: ContainerRef;
  /** Else the definition's `remoteUser`/`containerUser`, else the image's `User`. */
  readonly user?: string;
  /** The Docker id DevHub started, for `shutdownAction`: only that one is stopped. */
  readonly startedId?: string;
}

/** What a caller says about an attachment, before any of it is checked. */
export interface RequestedContainerAttachment {
  readonly ref: ContainerRef;
  readonly user?: string | undefined;
  readonly startedId?: string | undefined;
}

/** Docker's own rule for a container name. */
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
/** A label value DevHub filters `docker ps` by: one line, nothing invisible. */
function isLabelValue(value: string): boolean {
  return (
    value.length > 0 &&
    [...value].every((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
  );
}
/** A user as `docker exec -u` takes one: a name or uid, `:group` or `:gid` optional. */
const CONTAINER_USER =
  /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_][a-zA-Z0-9_.-]*)?$/;
/** A Docker id, short or full. */
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;

/**
 * The one way a `ContainerAttachment` is made, checked: a name Docker would
 * take, label values on one line, an absolute `devcontainer.json`, a user
 * `docker exec -u` takes and a Docker id. Anything else is
 * `INVALID_CONTAINER`.
 */
export function containerAttachment(
  requested: RequestedContainerAttachment,
): ContainerAttachment {
  const check = (ok: boolean): void => {
    if (!ok) throw invalid(DomainErrorCode.InvalidContainer);
  };
  let ref: ContainerRef;
  const raw = requested.ref;
  switch (raw.by) {
    case "name":
      check(CONTAINER_NAME.test(raw.name));
      ref = { by: "name", name: raw.name };
      break;
    case "compose":
      check(isLabelValue(raw.project) && isLabelValue(raw.service));
      ref = { by: "compose", project: raw.project, service: raw.service };
      break;
    case "devcontainer":
      check(raw.configFile.startsWith("/") && isLabelValue(raw.configFile));
      ref = { by: "devcontainer", configFile: raw.configFile };
      break;
    default:
      throw invalid(DomainErrorCode.InvalidContainer);
  }
  if (requested.user !== undefined) check(CONTAINER_USER.test(requested.user));
  if (requested.startedId !== undefined) {
    check(CONTAINER_ID.test(requested.startedId));
  }
  return {
    ref,
    ...(requested.user === undefined ? {} : { user: requested.user }),
    ...(requested.startedId === undefined
      ? {}
      : { startedId: requested.startedId }),
  };
}

export function sameContainerRef(
  left: ContainerRef,
  right: ContainerRef,
): boolean {
  switch (left.by) {
    case "name":
      return right.by === "name" && left.name === right.name;
    case "compose":
      return (
        right.by === "compose" &&
        left.project === right.project &&
        left.service === right.service
      );
    case "devcontainer":
      return (
        right.by === "devcontainer" && left.configFile === right.configFile
      );
  }
}

/** Whether two attachments (or their absence) say the same. */
export function sameContainerAttachment(
  left: ContainerAttachment | undefined,
  right: ContainerAttachment | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    sameContainerRef(left.ref, right.ref) &&
    left.user === right.user &&
    left.startedId === right.startedId
  );
}

/**
 * The place, spelled out for a person: the path, with the machine in front of
 * it when the machine is not this one.
 *
 * `host:path` rather than the key's `ssh://host/path`, because this is read and
 * the key is compared. It is what `scp` writes and what the person typed.
 */
export function locationLabel(location: WorkspaceLocation): string {
  switch (location.kind) {
    case "local":
      return location.path;
    case "ssh":
      return `${location.host}:${location.path}`;
  }
}

type RemoteScheme = "bare" | "scp" | "http" | "https" | "ssh";

const DEFAULT_PORTS: Readonly<Record<RemoteScheme, number | undefined>> = {
  bare: undefined,
  scp: undefined,
  http: 80,
  https: 443,
  ssh: 22,
};

function normalizeAuthority(authority: string): [string, number | undefined] {
  const trimmed = authority.trim();
  const colon = trimmed.lastIndexOf(":");
  if (colon > 0) {
    const host = trimmed.slice(0, colon);
    const port = trimmed.slice(colon + 1);
    if (host.length > 0 && port.length > 0 && /^[0-9]+$/.test(port)) {
      return [host, Number.parseInt(port, 10)];
    }
  }
  if (trimmed.length === 0) {
    throw invalid(DomainErrorCode.InvalidRemote);
  }
  return [trimmed, undefined];
}

/**
 * A normalised remote identity. Credentials, scheme, leading slash and a
 * trailing `.git` are deliberately absent, so HTTPS and SSH aliases compare
 * equal without touching Git or the network.
 */
export function remoteIdentity(input: string): RemoteIdentity {
  const raw = input.trim();
  if (raw.length === 0 || raw.includes("\0")) {
    throw invalid(DomainErrorCode.InvalidRemote);
  }
  const withoutQuery = raw.split(/[?#]/)[0] ?? "";

  let authority: string;
  let path: string;
  let scheme: RemoteScheme;
  const schemeMatch = /^(https|http|ssh):\/\/(.*)$/.exec(withoutQuery);
  if (!withoutQuery.includes("://")) {
    const colon = withoutQuery.indexOf(":");
    if (colon >= 0) {
      const at = withoutQuery.slice(0, colon).lastIndexOf("@");
      if (at < 0) {
        throw invalid(DomainErrorCode.InvalidRemote);
      }
      authority = withoutQuery.slice(at + 1, colon);
      path = withoutQuery.slice(colon + 1);
      scheme = "scp";
    } else {
      const slash = withoutQuery.indexOf("/");
      if (slash < 0) {
        throw invalid(DomainErrorCode.InvalidRemote);
      }
      authority = withoutQuery.slice(0, slash);
      path = withoutQuery.slice(slash + 1);
      scheme = "bare";
    }
  } else if (schemeMatch) {
    scheme = schemeMatch[1] as RemoteScheme;
    const rest = schemeMatch[2] ?? "";
    const slash = rest.indexOf("/");
    if (slash < 0) {
      throw invalid(DomainErrorCode.InvalidRemote);
    }
    const rawAuthority = rest.slice(0, slash);
    const at = rawAuthority.lastIndexOf("@");
    authority = at >= 0 ? rawAuthority.slice(at + 1) : rawAuthority;
    path = rest.slice(slash + 1);
  } else {
    throw invalid(DomainErrorCode.InvalidRemote);
  }

  const [rawHost, rawPort] = normalizeAuthority(authority);
  const defaultPort = DEFAULT_PORTS[scheme];
  const port =
    defaultPort !== undefined && rawPort === defaultPort ? undefined : rawPort;

  let normalizedPath = path.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  normalizedPath = normalizedPath.replace(/\.git$/, "");
  const host = rawHost.trim();
  if (
    host.length === 0 ||
    normalizedPath.length === 0 ||
    /\s/.test(host) ||
    /\s/.test(normalizedPath) ||
    normalizedPath
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    throw invalid(DomainErrorCode.InvalidRemote);
  }

  const lowerHost = host.toLowerCase();
  const finalPath =
    lowerHost === "github.com" ? normalizedPath.toLowerCase() : normalizedPath;
  const finalAuthority =
    port === undefined ? lowerHost : `${lowerHost}:${port}`;
  return `${finalAuthority}/${finalPath}` as RemoteIdentity;
}

/** A Git remote identity and its normalised aliases. */
export class Repository {
  readonly aliases: readonly RemoteIdentity[];

  constructor(
    readonly id: RepositoryId,
    readonly primaryRemote: RemoteIdentity,
    aliases: Iterable<RemoteIdentity> = [],
  ) {
    this.aliases = [
      ...new Set<RemoteIdentity>([primaryRemote, ...aliases]),
    ].sort();
  }

  matchesRemote(remote: RemoteIdentity): boolean {
    return this.aliases.includes(remote);
  }

  equals(other: Repository): boolean {
    return (
      this.id === other.id &&
      this.primaryRemote === other.primaryRemote &&
      this.aliases.length === other.aliases.length &&
      this.aliases.every((alias, index) => alias === other.aliases[index])
    );
  }
}

/**
 * Whose screen an Agent's program draws.
 *
 * It is not "which program to run" — that is the profile's `command`. It is the
 * only thing status detection can be keyed on, so `custom` is a real member
 * rather than an absence: it says, permanently, that DevHub has no manifest for
 * this screen and will not guess at one. An Agent on a `custom` profile is a
 * live pane with a `?` for a status, which is exactly what attaching an editor
 * or a plain command should get you.
 */
export const AGENT_PROFILE_KINDS = [
  "codex",
  "claude",
  "cursor",
  "opencode",
  "acp",
  "custom",
] as const;
export type AgentProfileKind = (typeof AGENT_PROFILE_KINDS)[number];

/**
 * The kinds DevHub can draw a conversation for (a GUI Agent): those whose
 * CLI has a structured protocol DevHub reads. `acp` is any agent that speaks
 * the Agent Client Protocol on stdio, declared by its command alone
 * (`docs/agent-gui.md`, "Any ACP agent").
 */
export const GUI_AGENT_KINDS = [
  "claude",
  "codex",
  "opencode",
  "cursor",
  "acp",
] as const satisfies readonly AgentProfileKind[];
export type GuiAgentKind = (typeof GUI_AGENT_KINDS)[number];

export function isGuiAgentKind(kind: string): kind is GuiAgentKind {
  return (GUI_AGENT_KINDS as readonly string[]).includes(kind);
}

/**
 * How an Agent is shown: its CLI's own screen in a terminal, or DevHub's
 * conversation view over the CLI's structured protocol.
 *
 * Decided once, when the Agent is launched, and never again: a new Agent is
 * a GUI wherever its kind has one (`launchPresentation`), and nothing — no
 * setting, no launch — chooses otherwise (statiolake/project-items#337). An
 * Agent carried on in its other presentation ("Continue in terminal", the
 * sign-in a GUI cannot do) is the one launch that is not, which is why it is
 * a field of the Agent and not of the profile snapshot the Agent keeps.
 */
export const AGENT_PRESENTATIONS = ["tui", "gui"] as const;
export type AgentPresentation = (typeof AGENT_PRESENTATIONS)[number];

/** A presentation named by something outside the model — the page, a wire. */
export function agentPresentation(raw: string): AgentPresentation {
  if (!(AGENT_PRESENTATIONS as readonly string[]).includes(raw)) {
    throw invalid(DomainErrorCode.InvalidProfile);
  }
  return raw as AgentPresentation;
}

/**
 * The presentations a kind can have, the one it falls back to first.
 *
 * GUI needs a structured protocol to read (`GUI_AGENT_KINDS`). A custom
 * profile is a terminal whatever it asks for, and an `acp` profile is a GUI
 * whatever it asks for: its command is the agent's protocol server, which
 * draws no screen. Asking either for the other is refused rather than
 * quietly shown the other way.
 */
export function presentationsFor(
  kind: AgentProfileKind,
): readonly AgentPresentation[] {
  if (kind === "acp") return ["gui"];
  return isGuiAgentKind(kind) ? ["tui", "gui"] : ["tui"];
}

/**
 * The presentation a new Agent of `kind` is launched in: a GUI wherever the
 * kind has one, else a terminal (`custom`, a command DevHub has no protocol
 * to read). DevHub decides it from the kind alone; nothing asks for it.
 */
export function launchPresentation(kind: AgentProfileKind): AgentPresentation {
  return presentationsFor(kind).includes("gui") ? "gui" : "tui";
}

export function validDisplayName(value: string): boolean {
  return value.trim().length > 0 && !value.includes("\0");
}

export function isEnvironmentName(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

/**
 * Which variables hold a key, by name: the one table every check of a
 * plain-text environment reads (`plaintextSecrets`).
 *
 * - `endings`: the last word of a name that makes it a key, each with the
 *   words before it that make it something else: `GH_TOKEN` is a key,
 *   `PAD_TOKEN` a tokenizer's padding token, `GOOGLE_APPLICATION_CREDENTIALS`
 *   the path of a credentials file, not one.
 * - `names`: keys whose name says so only in the middle, or by an
 *   abbreviation (`AWS_BEARER_TOKEN_BEDROCK`, `GITHUB_PAT`).
 *
 * Words are split at `_`, so a name in camelCase (`openaiApiKey`) or run
 * together (`MYAPIKEY`) is not seen: the rule names what it catches, and a
 * key under any other name is the person's to keep out of plain text.
 */
export const SECRET_VARIABLE_NAMES: {
  readonly endings: Readonly<Record<string, readonly string[]>>;
  readonly names: readonly string[];
} = {
  endings: {
    KEY: [
      "CACHE",
      "FOREIGN",
      "HOT",
      "IDEMPOTENCY",
      "PARTITION",
      "PUBLIC",
      "SORT",
    ],
    APIKEY: [],
    TOKEN: [
      "BOS",
      "CLS",
      "CONTINUATION",
      "END",
      "EOS",
      "MASK",
      "MAX",
      "NEXT",
      "PAD",
      "PAGE",
      "SEP",
      "SKIP",
      "START",
      "UNK",
    ],
    SECRET: ["NO"],
    PASSWORD: [],
    PASSWD: [],
    CREDENTIAL: [],
    CREDENTIALS: ["APPLICATION"],
  },
  names: ["AWS_BEARER_TOKEN_BEDROCK", "GITHUB_PAT"],
};

/** Whether a variable's name says it holds a key (`SECRET_VARIABLE_NAMES`). */
export function isSecretVariableName(name: string): boolean {
  const upper = name.toUpperCase();
  if (SECRET_VARIABLE_NAMES.names.includes(upper)) return true;
  const words = upper.split("_").filter((word) => word !== "");
  const last = words.at(-1);
  if (last === undefined) return false;
  const not = SECRET_VARIABLE_NAMES.endings[last];
  if (not === undefined) return false;
  const before = words.at(-2);
  return before === undefined || !not.includes(before);
}

/** The arguments a key is given on, which put it on the command line (`ps`). */
export const SECRET_ARGUMENT_FLAGS: readonly string[] = [
  "--api-key",
  "--token",
];

/**
 * The variable a profile kind's CLI reads in place of a key-giving argument
 * (`SECRET_ARGUMENT_FLAGS`), where its own documentation says so: a key an
 * earlier DevHub kept as that argument is moved to it (`startState`). Only
 * pairs the CLI documents: Cursor's `--api-key <key>` "can also use
 * CURSOR_API_KEY" (Cursor CLI reference, Parameters and Authentication).
 * Any other is never guessed.
 */
export const SECRET_ARGUMENT_VARIABLES: Readonly<
  Partial<Record<AgentProfileKind, Readonly<Record<string, string>>>>
> = {
  cursor: { "--api-key": "CURSOR_API_KEY" },
};

/**
 * One key-giving argument of an argv: its flag, the value it gives (none
 * when the flag is the last argument), and where that value is: `args[at]`,
 * `--flag=<value>` when `joined`, else the argument after the flag.
 */
export interface SecretArgument {
  readonly flag: string;
  readonly value: string | undefined;
  readonly at: number;
  readonly joined: boolean;
}

export function secretArguments(args: readonly string[]): SecretArgument[] {
  const found: SecretArgument[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    for (const flag of SECRET_ARGUMENT_FLAGS) {
      if (argument === flag) {
        found.push({
          flag,
          value: args[index + 1],
          at: index + 1,
          joined: false,
        });
        index += 1;
        break;
      }
      if (argument.startsWith(`${flag}=`)) {
        found.push({
          flag,
          value: argument.slice(flag.length + 1),
          at: index,
          joined: true,
        });
        break;
      }
    }
  }
  return found;
}

/**
 * What of a profile carries a key as plain text: a variable named like one
 * with a value (an empty one only takes an inherited key away), and an
 * argument that gives one. Both belong in DevHub's secret store, named in the
 * profile's `secrets`.
 */
export function plaintextSecrets(profile: {
  readonly env: Iterable<readonly [string, string]>;
  readonly args: readonly string[];
}): {
  readonly variables: string[];
  readonly arguments: readonly SecretArgument[];
} {
  const variables = [...profile.env]
    .filter(([name, value]) => value !== "" && isSecretVariableName(name))
    .map(([name]) => name);
  return { variables, arguments: secretArguments(profile.args) };
}

/**
 * The id the orchestrator's sessions launch under: not a profile of the
 * settings (`[orchestrator] profile` is gone) but the one DevHub makes from
 * `[orchestrator] model`, `effort` and `env` (`orchestratorLaunchProfile`),
 * so no profile may take it.
 */
export const ORCHESTRATOR_LAUNCH_ID = "devhub-orchestrator";

/**
 * Why no profile may take `ORCHESTRATOR_LAUNCH_ID`, as the person is told it:
 * the refusal of a save, the standing notice of a file that has one, and the
 * settings reference say it in these words.
 */
export function reservedProfileIdRule(): string {
  return `「${ORCHESTRATOR_LAUNCH_ID}」は DevHub が Orchestrator 自身のセッションに付ける ID なので、エージェントプロファイルには使えません。`;
}

/**
 * The standing notice of a profile the file gives that id
 * (`withoutReservedProfile`), naming the purposes and accounts it was taken
 * out of with it.
 */
export function reservedProfileProblem(setAside: {
  readonly displayName: string;
  readonly purposes: readonly string[];
  readonly account: boolean;
}): string {
  const from = [
    ...(setAside.purposes.length === 0
      ? []
      : [`[orchestrator.purposes] (${setAside.purposes.join(", ")})`]),
    ...(setAside.account ? ["[claude] accounts"] : []),
  ];
  const also =
    from.length === 0 ? "" : ` ${inWords(from, "and")} からも除外します。`;
  return `プロファイル ${setAside.displayName} は使われていません: ${reservedProfileIdRule()}${also} settings.toml で別の ID を付けてください。ほかの設定は有効です。`;
}

/** `a, b or c`. */
function inWords(items: readonly string[], last: string): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)!}`;
}

/**
 * The rule (`SECRET_VARIABLE_NAMES`, `SECRET_ARGUMENT_FLAGS`) as the person
 * is told it, made from the table itself: every notice, refusal, the
 * settings reference and the README (its test holds it to this) say it in
 * these words, and say what it cannot see.
 */
export function secretRuleSentence(): string {
  const { endings, names } = SECRET_VARIABLE_NAMES;
  const ends = Object.keys(endings).map((ending) => `_${ending}`);
  const not = Object.entries(endings).flatMap(([ending, before]) =>
    before.map((word) => `${word}_${ending}`),
  );
  return `DevHub takes for a key a variable with a value whose name, in any letter case, ends in ${inWords(ends, "or")} (but not ${inWords(not, "or")}), is one of those words alone (such as ${Object.keys(endings)[0]!}), or is ${inWords(names, "or")}, and the argument ${inWords(SECRET_ARGUMENT_FLAGS, "or")}. A name in camelCase or run together (openaiApiKey, MYAPIKEY) is not seen as a key's, so keep every key in secrets.`;
}

/**
 * `plaintextSecrets` as a sentence, or none when there is nothing: for one
 * of the settings' profiles, or for the orchestrator's own (`[orchestrator]
 * env`, which has no `secrets` of its own).
 */
export function plaintextSecretsProblem(
  owner: { readonly id: string; readonly displayName: string },
  profile: Parameters<typeof plaintextSecrets>[0],
): string | undefined {
  const found = plaintextSecrets(profile);
  const named = [
    ...found.variables.map((name) => `env ${name}`),
    ...found.arguments.map((each) => `the argument ${each.flag}`),
  ];
  if (named.length === 0) return undefined;
  if (owner.id === ORCHESTRATOR_LAUNCH_ID) {
    return `[orchestrator] env gives a key as plain text (${named.join(", ")}), so DevHub will not start the orchestrator's sessions. Take it out of [orchestrator] env in settings.toml: the orchestrator's Claude Code signs in as it does anywhere else. ${secretRuleSentence()}`;
  }
  return `The profile ${owner.displayName} gives a key as plain text (${named.join(", ")}), so DevHub will not start it. Keep the key in DevHub's secret store (pbpaste | devhub --tell secrets set <name>) and name it in the profile's secrets in settings.toml: secrets = { CURSOR_API_KEY = "<name>" }. ${secretRuleSentence()}`;
}

/**
 * What the Settings window is sent in place of a key the file gives as
 * plain text (`maskPlaintext`): the value never crosses to a page. Sent back
 * unchanged, it is the file's value again (`unmaskPlaintext`); anything else
 * in its place is a key the save would add, and is refused.
 */
export const PLAINTEXT_KEPT = "(kept as written in settings.toml)";

/** `env` and `args` with each plain-text key replaced by `PLAINTEXT_KEPT`. */
export function maskPlaintext(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
): { env: Record<string, string>; args: string[] } {
  const masked = { ...env };
  for (const name of plaintextSecrets({ env: Object.entries(env), args })
    .variables)
    masked[name] = PLAINTEXT_KEPT;
  const out = [...args];
  for (const each of secretArguments(args)) {
    if (each.value === undefined) continue;
    out[each.at] = each.joined
      ? `${each.flag}=${PLAINTEXT_KEPT}`
      : PLAINTEXT_KEPT;
  }
  return { env: masked, args: out };
}

/**
 * `maskPlaintext` undone against what the file says (`written`): a variable
 * still `PLAINTEXT_KEPT` is the file's value under the same name, and the
 * n-th key argument of a flag still `PLAINTEXT_KEPT` is the file's n-th of
 * that flag. One with nothing to come back to stays the mark, which a save
 * refuses (`validateConfig`).
 */
export function unmaskPlaintext(
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  written:
    | {
        readonly env: Readonly<Record<string, string>>;
        readonly args: readonly string[];
      }
    | undefined,
): { env: Record<string, string>; args: string[] } {
  const restored = { ...env };
  for (const [name, value] of Object.entries(env)) {
    const before = written?.env[name];
    if (
      value === PLAINTEXT_KEPT &&
      before !== undefined &&
      before !== "" &&
      isSecretVariableName(name)
    )
      restored[name] = before;
  }
  const out = [...args];
  const theirs = written === undefined ? [] : secretArguments(written.args);
  const seen = new Map<string, number>();
  for (const each of secretArguments(args)) {
    const nth = seen.get(each.flag) ?? 0;
    seen.set(each.flag, nth + 1);
    if (each.value !== PLAINTEXT_KEPT) continue;
    const before = theirs.filter((one) => one.flag === each.flag)[nth]?.value;
    if (before === undefined) continue;
    out[each.at] = each.joined ? `${each.flag}=${before}` : before;
  }
  return { env: restored, args: out };
}

/** A name in DevHub's secret store: `anthropic-api-key` (lower case, digits, `.`, `_`, `-`; at most 64). */
export const SECRET_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

/**
 * A user-configured profile snapshot. An Agent keeps a copy at launch so later
 * profile edits do not mutate an already-running session.
 *
 * `args` and `env` can carry credentials, so nothing here has a `toString` or
 * an inspection that would print them.
 */
export class AgentProfile {
  private constructor(
    readonly id: AgentProfileId,
    readonly displayName: string,
    readonly kind: AgentProfileKind,
    /**
     * The program to run. It is what makes the Agent an Agent; `kind` only
     * says whose screen it is, so that a detector knows how to read it.
     */
    readonly command: string,
    readonly args: readonly string[],
    readonly env: ReadonlyMap<string, string>,
    /** How an Agent from this profile is shown unless its launch says otherwise. */
    readonly presentation: AgentPresentation,
    /**
     * The model this Agent's start chose over its profile's (`--model` on
     * `agent new`, `issue assign`, `agent resume`; `model/agentModel.ts`),
     * already in `args` (`withModel`). Undefined: its start chose none, and
     * a `--model` in `args` is the profile's own, a resumed session's, or
     * `[agents.<cli>]`'s default (`cliDefaults.ts`) — which the arguments
     * alone cannot tell apart, so the choice is kept as its own fact.
     */
    readonly chosenModel: string | undefined,
    /**
     * Variables whose values are in DevHub's secret store, each by the
     * store's name (`[[agent_profiles]] secrets`). Names only: the value is
     * read by the launch itself, never kept here.
     */
    readonly secrets: ReadonlyMap<string, string>,
    /**
     * `[[agent_profiles]] bare`: a GUI session with no tools and the least
     * of a system prompt, none of DevHub's additions
     * (`main/agent/conversation/bare.ts`). Only a GUI Claude or Codex Agent.
     */
    readonly bare: boolean,
  ) {}

  static create(
    id: AgentProfileId,
    displayName: string,
    kind: AgentProfileKind,
    command: string,
    args: readonly string[] = [],
    env: ReadonlyMap<string, string> = new Map(),
    presentation: AgentPresentation = "tui",
    chosenModel?: string,
    secrets: ReadonlyMap<string, string> = new Map(),
    bare = false,
  ): AgentProfile {
    if (!validDisplayName(displayName)) {
      throw invalid(DomainErrorCode.InvalidDisplayName);
    }
    if (command.trim().length === 0 || command.includes("\0")) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (!presentationsFor(kind).includes(presentation)) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (
      bare &&
      ((kind !== "claude" && kind !== "codex") || presentation !== "gui")
    ) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (
      args.some((argument) => argument.includes("\0")) ||
      [...env].some(
        ([key, value]) =>
          key.length === 0 || key.includes("\0") || value.includes("\0"),
      ) ||
      [...secrets].some(
        ([key, name]) =>
          !isEnvironmentName(key) || !isSecretName(name) || env.has(key),
      )
    ) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    return new AgentProfile(
      id,
      displayName,
      kind,
      command,
      [...args],
      new Map([...env].sort(([left], [right]) => (left < right ? -1 : 1))),
      presentation,
      chosenModel,
      new Map([...secrets].sort(([left], [right]) => (left < right ? -1 : 1))),
      bare,
    );
  }

  /** This profile with its program as looked up on a machine. */
  withCommand(command: string): AgentProfile {
    return AgentProfile.create(
      this.id,
      this.displayName,
      this.kind,
      command,
      this.args,
      this.env,
      this.presentation,
      this.chosenModel,
      this.secrets,
      this.bare,
    );
  }

  equals(other: AgentProfile): boolean {
    if (
      this.id !== other.id ||
      this.displayName !== other.displayName ||
      this.kind !== other.kind ||
      this.command !== other.command ||
      this.presentation !== other.presentation ||
      this.chosenModel !== other.chosenModel ||
      this.bare !== other.bare ||
      this.args.length !== other.args.length ||
      this.env.size !== other.env.size ||
      this.secrets.size !== other.secrets.size
    ) {
      return false;
    }
    return (
      this.args.every((argument, index) => argument === other.args[index]) &&
      [...this.env].every(([key, value]) => other.env.get(key) === value) &&
      [...this.secrets].every(([key, name]) => other.secrets.get(key) === name)
    );
  }
}

/**
 * What an Agent is doing.
 *
 * `unknown` is not a failure and not a transient. It is the permanent answer
 * for an Agent whose screen DevHub has no detector for — a profile with a
 * command and no manifest — and it is what every Agent reports until a
 * detector for its kind says otherwise. Folding it into `error` would tell
 * somebody who deliberately attached a plain command that something is wrong;
 * folding it into `idle` would claim a reading nobody took.
 *
 * `background` is an Agent whose turn is over while something it set going
 * still works apart from it — a command run in the background, a subagent or
 * a teammate at work. It takes the person's next message as an idle Agent
 * does, and it is not idle: stopping it stops what is still working, and
 * the Agent usually takes its turn again by itself when that ends. Only a
 * conversation can tell it (`conversationStatus`); no screen detector reads
 * it.
 */
export const AGENT_STATUSES = [
  "working",
  "background",
  "waiting",
  "idle",
  "error",
  "unknown",
] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/**
 * Why an Agent is owed a look, expressed as the status that earned it.
 *
 * Unread is a fact about the person, not about the Agent — which is why it is
 * not a sixth status — but it always has a reason, and the reason is always a
 * status the Agent went into while nobody was watching. Carrying that status
 * rather than a vocabulary of its own is what lets the unread dot be drawn in
 * the same colour as the status mark that caused it, without anything having
 * to translate between two lists that could drift apart.
 */
export type UnreadReason = AgentStatus;

/**
 * Whether stopping this Agent would interrupt nothing.
 *
 * **One predicate, and this is it.** It decides whether `Cmd+Q X` on an Agent
 * asks "Stop this agent?" before stopping it, and it decides whether closing a
 * workspace asks about the Agents in it. A question whose answer is always yes
 * is what teaches people to dismiss the ones that matter, so an Agent sitting
 * at its prompt with nothing to lose is stopped without one.
 *
 * The reading is the reconciler's — the screen detectors' `AgentStatus` — and
 * only `idle` counts:
 *
 * - `working`: it is mid-task. Stopping it throws that away.
 * - `background`: its turn is over, but a command, a subagent or a teammate it
 *   started is still working, and stopping the Agent stops that too.
 * - `waiting`: it asked the person something and is holding for the answer.
 * - `error`: something is on its screen that says what went wrong, and the
 *   only copy of it is the screen.
 * - `unknown`: nobody has read this Agent — a profile with no detector, or one
 *   that has not been reconciled yet. Not knowing is not idle, and the
 *   question is the safe branch. See `AgentStatus`.
 *
 * The one `error` that interrupts nothing is a GUI Agent's conversation its
 * CLI stopped itself — signed out, or refusing to start (`cliStoppedItself`):
 * the CLI takes no turn, runs nothing, and what it said is in the journal,
 * not only on a screen.
 */
export function interruptsNothing(agent: {
  readonly status: AgentStatus;
  readonly failure?: { readonly code: AgentFailureCode } | undefined;
}): boolean {
  return agentIsIdle(agent.status) || cliStoppedItself(agent.failure);
}

/** Whether the reading is `idle`: the part of `interruptsNothing` a screen can tell. */
export function agentIsIdle(status: AgentStatus): boolean {
  return status === "idle";
}

/**
 * Whether the Agent is at a prompt that reads what is typed into it: idle, or
 * `background` — its turn is over and it takes the next message as it would
 * idle, while something it started still works. What the injection queue
 * sends on (`main/agent/injection.ts`) and what the review sheet tells the
 * person, from this one rule.
 */
export function agentAtPrompt(status: AgentStatus): boolean {
  return status === "idle" || status === "background";
}

/**
 * Whether the Agent is still at work: `working`, or `background` — its turn
 * is over, but a command, a subagent or a teammate it set going still runs,
 * and it usually takes its turn again by itself when that ends.
 *
 * **One rule for "is it done yet".** The other half is `agentTurnDone`. What
 * the person is told of their own Agents ("Finished", `agentNotifications.ts`), what the
 * orchestrator's invariant counts as working (`invariant.ts`, a 処理中
 * task with none of its agents at work is `idle`) all go by these two, so
 * neither says "done" while background work runs.
 */
export function agentAtWork(status: string): boolean {
  return status === "working" || status === "background";
}

/**
 * Whether the Agent is truly done: `idle`, with nothing it started still
 * running (not `background`). See `agentAtWork`.
 */
export function agentTurnDone(status: string): boolean {
  return status === "idle";
}
/**
 * Why an operation on one Agent was refused.
 *
 * A closed set, mirrored by `AgentFailureWire`, and deliberately separate from
 * the app-wide alert vocabulary: these are failures with a *subject*. They are
 * drawn where that subject is drawn — in the Agent's own pane and on its own
 * row — so the sentence sits next to the thing it is about, and the person is
 * not shown an application-wide banner about one pane.
 *
 * The tmux codes are distinct because reading them as one was the bug. Every
 * refusal of the Agent port used to arrive as "the agent runtime is
 * unavailable", which sent the reader to look at a tmux that was working
 * perfectly: a command that failed, a command that ran out of time and a
 * session somebody else already holds are three different things to do next.
 */
export const AGENT_FAILURE_CODES = [
  /** tmux itself cannot be reached — the binary, or the socket. */
  "agent_runtime_unavailable",
  /** tmux ran DevHub's command and refused it. */
  "tmux_command_failed",
  /** tmux did not answer DevHub's command inside its bound. */
  "tmux_command_timed_out",
  /** The session this Agent needs is not the session that is there. */
  "tmux_session_conflict",
  /** The profile this Agent would start from is not usable. */
  "agent_profile_unavailable",
  /** The Workspace this Agent belongs to is not open any more. */
  "workspace_unavailable",
  /**
   * A GUI Agent's host cannot be read: its journal stream stopped, or never
   * started, or its machine failed a command DevHub ran for it (did not
   * answer in time, could not be reached). The conversation is intact in the
   * host; DevHub attaches again once a round, and this stands until it has.
   */
  "conversation_host_lost",
  /**
   * A GUI Agent's CLI printed something of a kind DevHub knows in a shape it
   * does not (version skew). The conversation takes no more input.
   */
  "conversation_protocol_mismatch",
  /** A GUI Agent's CLI is not signed in. */
  "conversation_not_signed_in",
  /** A GUI Agent's CLI refused to start. */
  "conversation_refused",
  /**
   * DevHub stopped following a GUI Agent's conversation: its machine failed
   * it by a way other than the host's link, which is `conversation_host_lost`
   * instead — then it is `retryable` — or DevHub failed on what it read.
   */
  "conversation_failed",
  /**
   * A GUI Agent's idle CLI could not be stopped to free its memory, or a stop
   * of its CLI left something it started running. The conversation goes on.
   */
  "conversation_release_failed",
  /**
   * The Agent's machine is held for a Tailscale sign-in (`AgentFailure.signIn`
   * says which, and where): its connection waits on the person, or the
   * sign-in did not finish. Nothing about the Agent is wrong; nothing of it
   * can run there until the machine is signed in.
   */
  "machine_sign_in",
] as const;
export type AgentFailureCode = (typeof AGENT_FAILURE_CODES)[number];

/**
 * Whether a GUI Agent's failure is its CLI's own word that it stopped: it is
 * not signed in, or it refused to start. DevHub still reads the journal, the
 * CLI takes no turn, and a CLI started again (Restart Session) is the fix —
 * once the person has signed in, or changed what it refused.
 */
export function cliStoppedItself(
  failure: { readonly code: AgentFailureCode } | undefined,
): boolean {
  return (
    failure?.code === "conversation_not_signed_in" ||
    failure?.code === "conversation_refused"
  );
}

/**
 * What an Agent is introduced by where there is room for one thing: its
 * Sidebar row, that row's tooltip, the window title.
 *
 * **The one place that decides it**, so a row and a title cannot disagree
 * about which Agent this is. A name somebody gave it leads, because a person
 * who named an Agent did it to tell it from the rest, and the name is what
 * they will be scanning for. Otherwise what it says it is doing leads, because
 * DevHub's own labels — "Claude", "Claude 2" — say only what you started it
 * as; and an Agent that has said nothing leads with its label, because the
 * line is never empty.
 */
export function agentLeadingText(agent: {
  readonly displayName: string;
  readonly named?: boolean;
  readonly activity: string | undefined;
}): string {
  return agent.named === true
    ? agent.displayName
    : (agent.activity ?? agent.displayName);
}

/**
 * Which way an Agent can be carried on in its other presentation, if it can:
 * `"terminal"` for a GUI Agent, `"gui"` for a terminal Claude or Codex Agent.
 *
 * **The one place that decides it**, for the Sidebar's row menu. Only a
 * running Agent whose CLI has both presentations (Claude, Codex, OpenCode) has a way
 * across; a failed Agent's recovery is the failure's own (the Agent pane's
 * Continue in terminal). Whether the Agent is idle is not asked: main asks
 * first when it is not (`Coordinator.askAbout`).
 */
export function agentContinuation(agent: {
  readonly presentation: AgentPresentation;
  readonly profileKind: AgentProfileKind;
  readonly controlState: { readonly kind: string };
  readonly failure?: unknown;
}): "terminal" | "gui" | undefined {
  if (
    agent.failure !== undefined ||
    agent.controlState.kind !== "running" ||
    !isFollowedKind(agent.profileKind)
  ) {
    return undefined;
  }
  return agent.presentation === "gui" ? "terminal" : "gui";
}

/**
 * What Restart Session is for this Agent: available, or refused with why.
 *
 * **The one place that decides it.** The coordinator refuses `restart_agent`
 * by it (the Sidebar's menu, the chord and `/restart` all arrive there), and
 * the Agent pane and the Sidebar offer Try again and Restart Session by it,
 * so what is offered is what would be taken.
 *
 * A GUI Agent's restart is the host stopping the CLI and starting it again,
 * with DevHub following the same journal across the two. A terminal Agent's
 * is its tmux pane's process replaced (`respawn-pane -k`) by the same CLI
 * resuming the session it is in — the pane, its session and the Agent's row
 * stay. So it is refused for a terminal Agent whose CLI has no sessions DevHub
 * can resume (anything but Claude, Codex and OpenCode), where DevHub cannot reach the
 * host now, and where DevHub has stopped reading the journal — it would stop
 * at the same line again, since a replay reads the journal from the start.
 * Every other Agent can be restarted, and a CLI that stopped itself
 * (`cliStoppedItself`) is the case it is most for. Which session a terminal
 * Agent is in is read when it is restarted, from its own processes, and a
 * restart that cannot tell is refused then, saying why — never started on a
 * new conversation instead.
 */
export type AgentRestart =
  | { readonly kind: "available" }
  | { readonly kind: "refused"; readonly why: string };

export function agentRestart(agent: {
  readonly displayName: string;
  readonly presentation: AgentPresentation;
  readonly profileKind: AgentProfileKind;
  readonly failure?: { readonly code: AgentFailureCode } | undefined;
}): AgentRestart {
  if (agent.presentation !== "gui" && !isFollowedKind(agent.profileKind)) {
    return {
      kind: "refused",
      why: `「${agent.displayName}」は ${agent.profileKind} の CLI で動いており、再開できるセッションがないため、再起動するセッションがありません。`,
    };
  }
  switch (agent.failure?.code) {
    case "conversation_host_lost":
      return {
        kind: "refused",
        why: `いまは「${agent.displayName}」のホストに接続できず、CLI を再起動するのはそのホストです。DevHub は毎回再接続を試みるので、戻ったら再起動してください。`,
      };
    case "conversation_protocol_mismatch":
      return {
        kind: "refused",
        why: `「${agent.displayName}」の会話は読み取れない行で読み込みを止めており、再起動しても同じところで止まります。代わりにターミナルで続けてください。`,
      };
    case "conversation_failed":
      return {
        kind: "refused",
        why: `「${agent.displayName}」の会話の追跡を止めたため、再起動した CLI を追跡できません。表示される場所で追跡を再試行するか、ターミナルで続けてください。`,
      };
    default:
      return { kind: "available" };
  }
}

/**
 * The last refusal this Agent is still showing, and the tool's own words.
 *
 * `detail` is only ever something DevHub composed about its **own**
 * configuration, never provider output — the rule `PortFailure.detail` states
 * and the reason nothing here can leak a foreign tmux server's inventory.
 */
export interface AgentFailure {
  readonly code: AgentFailureCode;
  readonly detail?: string;
  /**
   * Following the conversation again can get past it: Retry is offered
   * (`followsAgain` in `main/agent/conversation/reading.ts`, the one rule).
   */
  readonly retryable?: true;
  /** `machine_sign_in`'s machine, and where its sign-in stands. */
  readonly signIn?: AgentSignIn;
  /**
   * The Agent was opened and has not started: its start waits on its machine,
   * or failed there (`agentWiring.ts`, `AgentStarts`). Retry starts it again.
   */
  readonly notStarted?: true;
}

/**
 * A machine's Tailscale sign-in, as an Agent's pane says it: the link to sign
 * in at while it waits (a one-time credential, shown only on the pane of the
 * person it is for), or why it did not finish.
 */
/** Whether two readings of a machine's sign-in say the same. */
function sameSignIn(
  a: AgentSignIn | undefined,
  b: AgentSignIn | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.state === "waiting")
    return b.state === "waiting" && a.host === b.host && a.url === b.url;
  return b.state === "failed" && a.host === b.host && a.reason === b.reason;
}

export type AgentSignIn =
  | {
      readonly state: "waiting";
      readonly host: string;
      readonly url?: string;
    }
  | {
      readonly state: "failed";
      readonly host: string;
      readonly reason: string;
    };

export const RUNTIME_HEALTHS = [
  "starting",
  "healthy",
  "degraded",
  "unavailable",
  "failed",
] as const;
export type RuntimeHealth = (typeof RUNTIME_HEALTHS)[number];

/**
 * Why a Workspace is unavailable, or cannot finish cleanup. These are the only
 * diagnostics the UI ever renders.
 */
export const DIAGNOSTIC_CODES = [
  "root_missing",
  "root_inaccessible",
  "close_agents_unknown",
  "close_terminal_unknown",
  "close_editor_unknown",
  "close_editor_starting",
  "close_editor_unresponsive",
  "close_editor_vetoed",
  "cleanup_failed",
  "runtime_unavailable",
  /**
   * The workspace's workbench kept stopping, so DevHub stopped building it.
   *
   * A workspace diagnostic and not an app-wide notice, because the workbench
   * that gave up belongs to exactly one workspace: every other row still has
   * its editor, and an app-wide failure about one dead workbench would be
   * false on the one surface errors are read from. It is terminal — only a person's Retry leaves it.
   */
  "editor_restart_exhausted",
  /** The workspace's workbench could not be started at all. */
  "editor_unavailable",
] as const;
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

/**
 * The steps a close is made of, in the order they run.
 *
 * `editor` is the question — VS Code's own unsaved-work dialog, through its
 * `unload` — and it comes first because every question is resolved before the
 * first destructive step. The rest are destructive and idempotent: each treats
 * "already gone" as success, so the next attempt simply repeats them.
 *
 * A step names a failure: which one stopped, and that is all a failed close
 * has to remember, because there is nothing to resume.
 */
export const CLOSE_STEPS = [
  "editor",
  "agents",
  "terminal",
  "view",
  "worktree",
  "state",
] as const;
export type CloseStep = (typeof CLOSE_STEPS)[number];

/** Product-level control lifecycle, independent of status and health. */
export type AgentControlState =
  | { readonly kind: "running" }
  | { readonly kind: "stopping" }
  | { readonly kind: "stop-failed"; readonly diagnostic: DiagnosticCode };

export const RUNNING: AgentControlState = { kind: "running" };
export const STOPPING: AgentControlState = { kind: "stopping" };

export function isInteractive(state: AgentControlState): boolean {
  return state.kind === "running";
}
export function canRetryStop(state: AgentControlState): boolean {
  return state.kind === "stop-failed";
}

/** Provider-free observation used for one atomic Agent reconciliation. */
/**
 * A GUI Agent's conversation standing stopped at a usage limit
 * (`limitStop` in `conversation.ts`): the stop's turn end, when the CLI said
 * the limit resets, and the failure's words.
 */
export interface AgentLimitStop {
  readonly entry: string;
  readonly resetsAt: number | undefined;
  readonly detail?: string;
}

/**
 * A GUI Agent's conversation stopped by a failure, waiting on someone to
 * get it going again (`agentStop` in `main/agent/conversation/reading.ts`,
 * the one reading): it is neither at work nor at its prompt. A usage limit
 * is not one of these: it has its own reading (`AgentLimitStop`), whose
 * reset ends it.
 *
 * - `sign_in`: the provider says the agent is not signed in; the person
 *   signs in again, then 再試行.
 * - `failed`: the provider or the CLI's process failed it — a turn that
 *   failed, a CLI that refused to start, a machine that failed DevHub —
 *   the person's to try again (再試行).
 * - `devhub`: DevHub itself failed on what the CLI said (it could not read
 *   it, or its own code threw): DevHub's fault, a trouble.
 */
export interface AgentStop {
  readonly kind: "sign_in" | "failed" | "devhub";
  /** What failed, in the provider's, the CLI's or DevHub's own words. */
  readonly detail: string;
}

export interface AgentObservation {
  readonly agentId: AgentId;
  readonly status: AgentStatus;
  readonly runtimeHealth: RuntimeHealth;
  /**
   * What the Agent says it is doing, or nothing if it has not said.
   *
   * A reading, exactly like `status`: the round that took it carries it, and a
   * round that could not read the Agent's pane repeats the last one rather
   * than clearing it. `main/agent/activity.ts` decides what counts as having
   * said something.
   */
  readonly activity: string | undefined;
  /**
   * A GUI Claude Agent's prompt cache, as its conversation last reported it;
   * absent for an Agent with nothing to say about one.
   */
  readonly promptCache?: PromptCache | undefined;
  /**
   * The turn running is not work on its task: upkeep of the conversation
   * (`isMaintenanceTurn`: a `/compact`, the CLI started again on its session)
   * or the past read again after a restart of DevHub; absent when it is
   * work.
   */
  readonly maintenance?: boolean;
  /** The turn running answers the Workspace's group chat (`isGroupTurn`). */
  readonly groupTurn?: true;
  /** Its idle CLI is stopped, the host waiting in its place; absent when running. */
  readonly asleep?: true;
  /**
   * Which context a message sent to a GUI Agent now lands in
   * (`contextKey` in `conversation.ts`); absent for a terminal Agent.
   */
  readonly contextKey?: string;
  /** The model and effort a GUI Agent's session runs on (`sessionRuns`). */
  readonly runs?: SessionRuns;
  /** The permission prompt a GUI Agent waits on (`permissionAsk`). */
  readonly permission?: PermissionAsk;
  /** The question a GUI Agent asks through its CLI's question tool. */
  readonly question?: QuestionAsk;
  /** A GUI Agent's conversation stands stopped at a usage limit (`limitStop`). */
  readonly limitStop?: AgentLimitStop;
  /** A GUI Agent's conversation stands stopped by a failure (`AgentStop`). */
  readonly stop?: AgentStop;
  /** How a GUI Agent's last turn ended (`lastTurnOutcome`). */
  readonly lastTurn?: TurnOutcome;
  /** What DevHub is holding for this Agent, and why it has not gone yet. */
  readonly injection: AgentInjection;
  /**
   * A failure that is a reading, not a refusal: true of the Agent for as long
   * as the round keeps finding it, and gone the first round that does not.
   *
   * A GUI Agent's conversation can be unreadable or broken for many rounds
   * running, so it cannot be a one-shot refusal that the next reading retires.
   * Carried here, it is retired by the same rule — the next reading — because
   * the next reading is simply the one that no longer says it. A terminal
   * Agent's rounds never carry one.
   */
  readonly failure: AgentFailure | undefined;
}

/**
 * Why text DevHub means to send an Agent has not been sent.
 *
 * Held here so a row can say it. A queue that waits without saying what it is
 * waiting for is indistinguishable from a queue that has forgotten, and the
 * reason is always known — see `main/agent/injection.ts` for the rule.
 */
export type AgentInjectionWait =
  | "nothing_queued"
  /**
   * Composed, but nobody has agreed to the wording yet.
   *
   * Not a property of the Agent's screen at all, which is why it leads this
   * list: however free the prompt is, DevHub is not entitled to type a sentence
   * the person has not looked at. See `main/agent/injection.ts`.
   */
  | "awaiting_review"
  /** The prompt is free; the queue is making sure it stays that way. */
  | "settling"
  | "agent_busy"
  /** Stopped on a question. That screen wants a keypress, never a sentence. */
  | "agent_asking"
  /** A screen no manifest describes, so no keystroke has a known meaning. */
  | "agent_unreadable";

/**
 * What became of the last thing DevHub meant to say to this Agent.
 *
 * One vocabulary for all four endings, so a row never has to work out which of
 * two fields to believe. `sent` is kept and not merely inferred from an empty
 * queue: "nothing is waiting" and "it went" are different sentences, and the
 * second is the one a person who just pressed a button is asking about.
 */
export type AgentInjectionResult =
  | { readonly kind: "sent" }
  /** The person closed the review sheet. The Agent keeps running. */
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string };

export interface AgentInjection {
  readonly queued: number;
  readonly waitingFor: AgentInjectionWait;
  /** How the last one ended, until the next one ends differently. */
  readonly lastResult: AgentInjectionResult | undefined;
  /**
   * A GUI Agent's conversation's `written` (`ConversationFacts.written`),
   * read with the status in the same reading: a write's receipt is folded
   * into the status once this reaches it. Absent for a terminal Agent.
   */
  readonly written?: number;
  /**
   * Since when DevHub's words have waited for it, not taken: written and
   * silent (`ConversationFacts.silentSince`), or queued here while it sat at
   * its prompt and nothing was written (`AgentInjectionQueue`) — the
   * earlier. Absent while nothing so waits.
   */
  readonly silentSince?: number;
  /**
   * DevHub's words are in flight in a GUI Agent's conversation: written and
   * not yet taken by a turn (`AgentInjectionQueue.state`). It reads as
   * sending, as queued words do.
   */
  readonly inFlight?: true;
}

function sameResult(
  a: AgentInjectionResult | undefined,
  b: AgentInjectionResult | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind !== b.kind) return false;
  return a.kind !== "failed" || a.reason === (b as { reason: string }).reason;
}

export const NO_INJECTION: AgentInjection = {
  queued: 0,
  waitingFor: "nothing_queued",
  lastResult: undefined,
};

/**
 * A complete provider reconciliation. Missing provider Agents are represented
 * by `exited`; both lists are applied atomically once every identity is known.
 */
export interface AgentReconciliation {
  readonly observations: readonly AgentObservation[];
  readonly exited: readonly AgentId[];
}

/** Validated, provider-free restoration record for an existing Agent. */
export interface AgentRestoreRecord {
  readonly id: AgentId;
  readonly workspaceId: WorkspaceId;
  readonly profile: AgentProfile;
  /** How it was launched to be shown. See `AgentPresentation`. */
  readonly presentation: AgentPresentation;
  readonly ordinal: number;
  readonly temporaryName?: string;
  /**
   * Whether `temporaryName` is a name a person gave it. See `Agent.named`.
   * Absent is not: a name is only a person's when something said it was.
   */
  readonly named?: boolean;
  /** Its own key/value pairs (`agentMeta.ts`); absent is none. */
  readonly meta?: AgentMeta;
  /** Under the orchestrator's management. See `Agent.managed`; absent is not. */
  readonly managed?: boolean;
  readonly status: AgentStatus;
  readonly runtimeHealth: RuntimeHealth;
  readonly controlState: AgentControlState;
  /** Why this Agent is unread, or nothing if it has been read. */
  readonly unread?: UnreadReason;
}

export function agentRestoreRecord(
  record: AgentRestoreRecord,
): AgentRestoreRecord {
  if (!Number.isInteger(record.ordinal) || record.ordinal === 0) {
    throw invalid(DomainErrorCode.InvalidOrdinal);
  }
  if (!presentationsFor(record.profile.kind).includes(record.presentation)) {
    throw invalid(DomainErrorCode.InvalidProfile);
  }
  if (
    record.temporaryName !== undefined &&
    !validDisplayName(record.temporaryName)
  ) {
    throw invalid(DomainErrorCode.InvalidDisplayName);
  }
  if (record.meta === undefined) return record;
  let meta: AgentMeta;
  try {
    meta = checkedMeta(record.meta);
  } catch {
    throw invalid(DomainErrorCode.InvalidMetadata);
  }
  return { ...record, meta };
}

/** Agent resource owned by exactly one Workspace. */
export class Agent {
  private nameOverride: string | undefined;
  /**
   * Whether a person gave this Agent the name it has.
   *
   * Its own fact rather than read off `nameOverride`, because an override is
   * not always somebody's word: a state file written before this fact existed
   * holds every Agent's label as its override — "Claude", "Claude 2" — and
   * there is no telling those from a name typed into the rename sheet. So
   * those load as not named, which is what they look like, and an Agent is
   * named only by `rename`, the one way a person names an Agent.
   */
  private namedValue: boolean;
  /**
   * What this Agent last said it was doing.
   *
   * Deliberately not part of `AgentRestoreRecord`. It is a reading of a pane
   * that is being taken again 300ms from now, so a value restored from disk
   * would be a sentence the Agent said before DevHub last closed, shown as
   * though it had just said it. The row is wordless until the reconciler reads
   * one, which is the same thing `status` does with `unknown`.
   */
  private activityValue: string | undefined;
  private promptCacheValue: PromptCache | undefined;
  private maintenanceValue = false;
  private groupTurnValue = false;
  private asleepValue = false;
  private contextKeyValue: string | undefined;
  private runsValue: SessionRuns | undefined;
  private permissionValue: PermissionAsk | undefined;
  private questionValue: QuestionAsk | undefined;
  private limitStopValue: AgentLimitStop | undefined;
  private stopValue: AgentStop | undefined;
  private lastTurnValue: TurnOutcome | undefined;
  private injectionValue: AgentInjection = NO_INJECTION;
  /**
   * The ids of the actions a person ticked as automatic for this Agent: sent
   * on their own when their Smart Button would appear (`automaticActions.ts`).
   *
   * Not part of `AgentRestoreRecord`, like `activity`: it is an instruction
   * given for this run of DevHub, and an Agent that went on acting on its own
   * after a restart would be acting on a word nobody has said since.
   */
  private automaticActionsValue: readonly string[] = [];
  /**
   * Its own key/value pairs: what a person or an agent said about it that
   * DevHub has no field for (`agentMeta.ts`). Part of `AgentRestoreRecord`,
   * unlike `activity`: it is something somebody said, and stays said.
   */
  private metaValue: AgentMeta = NO_META;
  /**
   * Whether the orchestrator manages this Agent: its activity is the
   * orchestrator's to watch (`docs/orchestrator.md`, "Managed agents"), and
   * DevHub holds it to the invariant. Set where it was started — the
   * orchestrator's `--managed`, never the window's New Agent or Assign Issue —
   * and set by `agent manage` (only DevHub clears it). Part of
   * `AgentRestoreRecord`, like `meta`: something somebody said about it.
   */
  private managedValue = false;

  /**
   * The refusal this Agent's pane is still showing, or nothing.
   *
   * There is no dismiss, and there is deliberately no timer. It is retired by
   * the one event that makes it untrue — the next reconcile that actually read
   * this Agent — so a pane that says the runtime would not answer stops saying
   * it the moment the runtime answers, and goes on saying it until then. A
   * failure a person could dismiss while the condition held would be a failure
   * they could hide from themselves.
   */
  private failureValue: AgentFailure | undefined;

  private constructor(
    readonly id: AgentId,
    readonly workspaceId: WorkspaceId,
    /**
     * The profile its CLI runs from. It changes only by a switch of profile
     * (`switchProfile`): another profile of the same CLI, on the same
     * session, the Agent, its pane and its conversation kept.
     */
    private profileValue: AgentProfile,
    /**
     * How this Agent is shown, fixed when it was launched.
     *
     * Its own field rather than the profile snapshot's, because the snapshot
     * says which settings it came from and this says what the launch asked
     * for — which a launch may have turned the other way for this one Agent.
     */
    readonly presentation: AgentPresentation,
    /** Its number among its Workspace's Agents of its profile; a switch of profile numbers it again. */
    private ordinalValue: number,
    nameOverride: string | undefined,
    named: boolean,
    private statusValue: AgentStatus,
    private runtimeHealthValue: RuntimeHealth,
    private controlStateValue: AgentControlState,
    /**
     * The Agent wanted you and nobody has looked yet, and why.
     *
     * It is a fact about the *person*, not about the Agent, which is why it is
     * a field of its own rather than a fifth status: an Agent can be waiting and
     * read (you are looking at it now), or idle and unread (it finished, you
     * never came). Collapsing the two would lose the second, which is the one
     * worth a glow. The value is the reason — see `UnreadReason` — and
     * `undefined` is read.
     */
    private unreadValue: UnreadReason | undefined,
  ) {
    this.nameOverride = nameOverride;
    // A name somebody gave it is a name; a flag with no name under it is not.
    this.namedValue = named && nameOverride !== undefined;
  }

  static create(
    id: AgentId,
    owner: WorkspaceId,
    profile: AgentProfile,
    ordinal: number,
    presentation: AgentPresentation,
  ): Agent {
    return Agent.restore(
      agentRestoreRecord({
        id,
        workspaceId: owner,
        profile,
        presentation,
        ordinal,
        // Nothing has read this Agent's screen yet, and "idle" would be a
        // reading. The first reconcile replaces it.
        status: "unknown",
        runtimeHealth: "starting",
        controlState: RUNNING,
      }),
    );
  }

  static restore(record: AgentRestoreRecord): Agent {
    const validated = agentRestoreRecord(record);
    const agent = new Agent(
      validated.id,
      validated.workspaceId,
      validated.profile,
      validated.presentation,
      validated.ordinal,
      validated.temporaryName,
      validated.named === true,
      validated.status,
      validated.runtimeHealth,
      validated.controlState,
      validated.unread,
    );
    if (validated.meta !== undefined) agent.metaValue = validated.meta;
    agent.managedValue = validated.managed === true;
    return agent;
  }

  clone(): Agent {
    const copy = new Agent(
      this.id,
      this.workspaceId,
      this.profile,
      this.presentation,
      this.ordinal,
      this.nameOverride,
      this.namedValue,
      this.statusValue,
      this.runtimeHealthValue,
      this.controlStateValue,
      this.unreadValue,
    );
    copy.activityValue = this.activityValue;
    copy.promptCacheValue = this.promptCacheValue;
    copy.maintenanceValue = this.maintenanceValue;
    copy.groupTurnValue = this.groupTurnValue;
    copy.asleepValue = this.asleepValue;
    copy.contextKeyValue = this.contextKeyValue;
    copy.runsValue = this.runsValue;
    copy.permissionValue = this.permissionValue;
    copy.questionValue = this.questionValue;
    copy.limitStopValue = this.limitStopValue;
    copy.stopValue = this.stopValue;
    copy.injectionValue = this.injectionValue;
    copy.automaticActionsValue = this.automaticActionsValue;
    copy.metaValue = this.metaValue;
    copy.managedValue = this.managedValue;
    copy.failureValue = this.failureValue;
    return copy;
  }

  get profile(): AgentProfile {
    return this.profileValue;
  }

  get ordinal(): number {
    return this.ordinalValue;
  }

  /**
   * Run from another profile of the same CLI from now on (a switch of
   * profile: `restart_agent` with a profile), numbered `ordinal` among its
   * Workspace's Agents of that profile. Another CLI is refused: a session
   * goes on only under the CLI that keeps it.
   */
  switchProfile(profile: AgentProfile, ordinal: number): void {
    if (profile.kind !== this.profileValue.kind) {
      throw invalid(DomainErrorCode.InvalidProfile);
    }
    if (!Number.isInteger(ordinal) || ordinal === 0) {
      throw invalid(DomainErrorCode.InvalidOrdinal);
    }
    this.profileValue = profile;
    this.ordinalValue = ordinal;
  }

  get displayName(): string {
    return (
      this.nameOverride ?? `${this.profile.displayName} ${String(this.ordinal)}`
    );
  }

  get temporaryName(): string | undefined {
    return this.nameOverride;
  }

  /** Whether a person gave it its name. See `namedValue`. */
  get named(): boolean {
    return this.namedValue;
  }

  /** Its own key/value pairs. See `metaValue`. */
  get meta(): AgentMeta {
    return this.metaValue;
  }

  /** Set one pair, or remove it with no value; whether anything changed. */
  setMeta(key: string, value: string | undefined): boolean {
    let next: AgentMeta;
    try {
      next = withMeta(this.metaValue, key, value);
    } catch {
      throw invalid(DomainErrorCode.InvalidMetadata);
    }
    if (next === this.metaValue) return false;
    this.metaValue = next;
    return true;
  }

  /** Whether the orchestrator manages it. See `managedValue`. */
  get managed(): boolean {
    return this.managedValue;
  }

  /**
   * Put it under the orchestrator's management, or take it out; whether
   * anything changed. A terminal Agent is never put there: DevHub cannot
   * read what its turns did (`model/turns.ts`, `turnReadable`). One kept
   * managed from before is the controller's to take out, said
   * (`releaseTerminalAgents`).
   */
  setManaged(managed: boolean): boolean {
    if (this.managedValue === managed) return false;
    if (managed && this.presentation !== "gui")
      throw invalid(DomainErrorCode.TerminalAgentUnmanageable);
    this.managedValue = managed;
    return true;
  }

  get status(): AgentStatus {
    return this.statusValue;
  }

  /** Its prompt cache, as its conversation last reported it. */
  get promptCache(): PromptCache | undefined {
    return this.promptCacheValue;
  }

  setPromptCache(cache: PromptCache | undefined): boolean {
    if (this.promptCacheValue === cache) return false;
    this.promptCacheValue = cache;
    return true;
  }

  /** Whether the turn running is upkeep, not work (`isMaintenanceTurn`). */
  get maintenance(): boolean {
    return this.maintenanceValue;
  }

  /** Which context a message sent now lands in (`contextKey`), if known. */
  get contextKey(): string | undefined {
    return this.contextKeyValue;
  }

  /** The permission prompt it waits on (`permissionAsk`), if any. */
  get permission(): PermissionAsk | undefined {
    return this.permissionValue;
  }

  /** A prompt is one request: the same id, the same prompt. */
  setPermission(ask: PermissionAsk | undefined): boolean {
    if (this.permissionValue?.request === ask?.request) return false;
    this.permissionValue = ask;
    return true;
  }

  /** The question it asks through its CLI's question tool, if any. */
  get question(): QuestionAsk | undefined {
    return this.questionValue;
  }

  setQuestion(ask: QuestionAsk | undefined): boolean {
    if (this.questionValue?.request === ask?.request) return false;
    this.questionValue = ask;
    return true;
  }

  /** The usage limit its conversation stands stopped at (`limitStop`), if any. */
  get limitStop(): AgentLimitStop | undefined {
    return this.limitStopValue;
  }

  /** Read by main only (the orchestrator): no revision. */
  setLimitStop(stop: AgentLimitStop | undefined): void {
    this.limitStopValue = stop;
  }

  /** The failure its conversation stands stopped by (`AgentStop`), if any. */
  get stop(): AgentStop | undefined {
    return this.stopValue;
  }

  /** Read by main only (the orchestrator, the profile picker): no revision. */
  setStop(stop: AgentStop | undefined): void {
    this.stopValue = stop;
  }

  /** How its conversation's last turn ended (`lastTurnOutcome`), if one has. */
  get lastTurn(): TurnOutcome | undefined {
    return this.lastTurnValue;
  }

  /** Read by main only (the orchestrator): no revision. */
  setLastTurn(outcome: TurnOutcome | undefined): void {
    this.lastTurnValue = outcome;
  }

  /** The model and effort its session runs on (`sessionRuns`); GUI only. */
  get runs(): SessionRuns | undefined {
    return this.runsValue;
  }

  setRuns(runs: SessionRuns | undefined): boolean {
    const now = this.runsValue;
    if (now?.model === runs?.model && now?.effort === runs?.effort)
      return false;
    this.runsValue = runs;
    return true;
  }

  setContextKey(key: string | undefined): boolean {
    if (this.contextKeyValue === key) return false;
    this.contextKeyValue = key;
    return true;
  }

  /** Whether its idle CLI is stopped (`ConversationReading.asleep`). */
  get asleep(): boolean {
    return this.asleepValue;
  }

  setAsleep(asleep: boolean): boolean {
    if (this.asleepValue === asleep) return false;
    this.asleepValue = asleep;
    return true;
  }

  /** Whether the turn running answers the group chat (`isGroupTurn`). */
  get groupTurn(): boolean {
    return this.groupTurnValue;
  }

  setGroupTurn(groupTurn: boolean): boolean {
    if (this.groupTurnValue === groupTurn) return false;
    this.groupTurnValue = groupTurn;
    return true;
  }

  setMaintenance(maintenance: boolean): boolean {
    if (this.maintenanceValue === maintenance) return false;
    this.maintenanceValue = maintenance;
    return true;
  }

  /** What the Agent says it is doing, in its own words, or nothing. */
  get activity(): string | undefined {
    return this.activityValue;
  }

  /** What DevHub is holding for this Agent, and why. */
  get injection(): AgentInjection {
    return this.injectionValue;
  }

  /** The actions ticked as automatic for it. See `automaticActionsValue`. */
  get automaticActions(): readonly string[] {
    return this.automaticActionsValue;
  }

  setAutomaticAction(actionId: string, automatic: boolean): boolean {
    const has = this.automaticActionsValue.includes(actionId);
    if (has === automatic) return false;
    this.automaticActionsValue = automatic
      ? [...this.automaticActionsValue, actionId]
      : this.automaticActionsValue.filter((id) => id !== actionId);
    return true;
  }

  get runtimeHealth(): RuntimeHealth {
    return this.runtimeHealthValue;
  }

  /** The refusal this Agent is still showing, or nothing. */
  get failure(): AgentFailure | undefined {
    return this.failureValue;
  }

  /** An operation on this Agent was refused. Shown until a reconcile succeeds. */
  fail(failure: AgentFailure): boolean {
    if (
      this.failureValue?.code === failure.code &&
      this.failureValue.detail === failure.detail &&
      this.failureValue.retryable === failure.retryable &&
      this.failureValue.notStarted === failure.notStarted &&
      sameSignIn(this.failureValue.signIn, failure.signIn)
    ) {
      return false;
    }
    this.failureValue = failure;
    return true;
  }

  /**
   * A reconcile read this Agent, so whatever it last refused is no longer news.
   *
   * The whole lifetime rule, in one place. Nothing else clears a failure,
   * because a rule applied at each raising site is a rule the next raising
   * site forgets.
   */
  clearFailure(): boolean {
    if (this.failureValue === undefined) return false;
    this.failureValue = undefined;
    return true;
  }

  get controlState(): AgentControlState {
    return this.controlStateValue;
  }

  get unread(): UnreadReason | undefined {
    return this.unreadValue;
  }

  setUnread(unread: UnreadReason | undefined): boolean {
    if (this.unreadValue === unread) return false;
    this.unreadValue = unread;
    return true;
  }

  get isInteractive(): boolean {
    return isInteractive(this.controlStateValue);
  }

  get canRetryStop(): boolean {
    return canRetryStop(this.controlStateValue);
  }

  rename(displayName: string): boolean {
    if (!validDisplayName(displayName)) {
      throw invalid(DomainErrorCode.InvalidDisplayName);
    }
    // The same words are news when they were DevHub's until now: a person
    // who types "Claude 2" over the label "Claude 2" has named it.
    if (this.nameOverride === displayName && this.namedValue) {
      return false;
    }
    this.nameOverride = displayName;
    this.namedValue = true;
    return true;
  }

  /** Back to the name DevHub gives it, which nobody gave it. */
  resetName(): boolean {
    if (this.nameOverride === undefined) {
      return false;
    }
    this.nameOverride = undefined;
    this.namedValue = false;
    return true;
  }

  setStatus(status: AgentStatus): boolean {
    if (this.statusValue === status) {
      return false;
    }
    this.statusValue = status;
    return true;
  }

  setInjection(injection: AgentInjection): boolean {
    const current = this.injectionValue;
    if (
      current.queued === injection.queued &&
      current.waitingFor === injection.waitingFor &&
      current.written === injection.written &&
      current.silentSince === injection.silentSince &&
      current.inFlight === injection.inFlight &&
      sameResult(current.lastResult, injection.lastResult)
    ) {
      return false;
    }
    this.injectionValue = injection;
    return true;
  }

  setActivity(activity: string | undefined): boolean {
    if (this.activityValue === activity) {
      return false;
    }
    this.activityValue = activity;
    return true;
  }

  setRuntimeHealth(health: RuntimeHealth): boolean {
    if (this.runtimeHealthValue === health) {
      return false;
    }
    this.runtimeHealthValue = health;
    return true;
  }

  requestStop(): boolean {
    if (this.controlStateValue.kind === "stopping") {
      return false;
    }
    this.controlStateValue = STOPPING;
    return true;
  }

  markStopFailed(diagnostic: DiagnosticCode): boolean {
    if (this.controlStateValue.kind === "running") {
      throw invalid(DomainErrorCode.InvalidAgentControlTransition);
    }
    if (
      this.controlStateValue.kind === "stop-failed" &&
      this.controlStateValue.diagnostic === diagnostic
    ) {
      return false;
    }
    this.controlStateValue = { kind: "stop-failed", diagnostic };
    return true;
  }

  returnToRunning(): boolean {
    if (this.controlStateValue.kind === "running") {
      return false;
    }
    this.controlStateValue = RUNNING;
    return true;
  }
}

/**
 * What this Workspace's close has to say — the one it is running, or the last
 * one that stopped.
 *
 * Never persisted, and deliberately not a progress record. A close is a fixed
 * sequence of idempotent steps run in one go (`Coordinator.closeWorkspace`);
 * there is no midpoint worth writing down, because repeating a step that
 * already ran finds it already done. What survives a failure is *what to say*:
 * which step stopped, and why.
 */
export type WorkspaceClose =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | {
      readonly kind: "failed";
      readonly step: CloseStep;
      readonly diagnostic: DiagnosticCode;
      /**
       * What the tool that refused actually said — git's last line, an errno.
       *
       * The diagnostic is a closed set, so it can only ever say which *kind*
       * of thing went wrong; "A cleanup step did not finish" is true of every
       * `git worktree remove` failure there is. The one sentence that tells a
       * person what to do next is the one git wrote, so it travels instead of
       * being replaced by a category. Nothing is invented here: this is only
       * ever the tool's own words, never a sentence DevHub composed at the
       * raising site.
       */
      readonly detail?: string;
    };

export const CLOSE_IDLE: WorkspaceClose = { kind: "idle" };

function sameClose(left: WorkspaceClose, right: WorkspaceClose): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "failed" && right.kind === "failed") {
    return (
      left.step === right.step &&
      left.diagnostic === right.diagnostic &&
      left.detail === right.detail
    );
  }
  return true;
}

/**
 * Workspace availability: whether its folder is there.
 *
 * It does not say anything about a close. It used to carry `closing` and
 * `closing-failed` too, so a workspace whose root vanished mid-close had one
 * fact overwrite the other, and a state file could name a close no launch was
 * running any more. The close lives beside this, in `Workspace.close`.
 */
export type WorkspaceState =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: DiagnosticCode };

export const AVAILABLE: WorkspaceState = { kind: "available" };

export function isWorkspaceAvailable(state: WorkspaceState): boolean {
  return state.kind === "available";
}

function sameWorkspaceState(
  left: WorkspaceState,
  right: WorkspaceState,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "unavailable" && right.kind === "unavailable") {
    return left.reason === right.reason;
  }
  return true;
}

/**
 * A Workspace is an open context rooted at one canonical folder. Repository
 * identity is optional and never replaces Workspace identity.
 *
 * It does not know which Issue it is about, and deliberately no longer does.
 * DevHub used to write that down when the person assigned an Issue, on the
 * reasoning that a record is the only thing that stays true — but the thing it
 * has to stay true *about* is what is checked out right now, and a record
 * cannot follow a checkout. A workspace assigned Issue 128 and then switched to
 * `master` went on claiming 128, which is the wrong answer at the moment
 * somebody most needs the right one. The branch is the fact; see
 * `issueFromBranch`, which is now the only way a workspace is linked to
 * an Issue — a tracker's included, which the branch names in full
 * (`owner/repo#128`, `branchIssueMark`).
 */
export class Workspace {
  private readonly agentList: Agent[] = [];
  /** Its own terminals' panes. In memory only — see `terminalActivity.ts`. */
  private terminalPanes = new TerminalPanes();

  constructor(
    readonly id: WorkspaceId,
    private locationValue: WorkspaceLocation,
    private selectedPathValue: DisplayPath,
    private repositoryIdValue: RepositoryId | undefined = undefined,
    private stateValue: WorkspaceState = AVAILABLE,
  ) {}

  /** See `WorkspaceClose`. In memory only; a launch starts every close idle. */
  private closeValue: WorkspaceClose = CLOSE_IDLE;

  /**
   * Whether the orchestrator manages this Workspace: the same flag as
   * `Agent.managed`, said of a folder — the orchestrator's work is in it.
   * Set when the orchestrator's side opens a folder that was not open
   * (`devhub --tell workspace open`, worktrees included, and `issue assign`,
   * from the orchestrator agent or an agent it manages), when one of its
   * Agents is put under management (`--managed`, `agent manage`:
   * `AppModel.setAgentManaged`), and by `workspace manage`; cleared only by
   * DevHub (`AppModel.setWorkspaceManaged`). Kept in `state.json`
   * (`managed`). The Sidebar
   * draws a managed Workspace under the Orchestrator row, in its lane, and
   * it stays there when its last managed Agent has gone
   * (`docs/orchestrator.md`, "The orchestrator's work in the Sidebar").
   */
  private managedValue = false;

  /**
   * Whether the person opened this folder themselves (Cmd+F, the picker,
   * `devhub --tell` from their shell or an Agent of their own): a
   * pinned Workspace is drawn among the person's rows until it is closed,
   * whether or not the orchestrator also manages it. Kept in `state.json`
   * (`pinned`).
   */
  private pinnedValue = false;

  /**
   * The container attached as its toolchain, if any
   * (`docs/container-workspaces.md`). Kept in `state.json` (`container`).
   */
  private containerValue: ContainerAttachment | undefined = undefined;

  clone(): Workspace {
    const copy = new Workspace(
      this.id,
      this.locationValue,
      this.selectedPathValue,
      this.repositoryIdValue,
      this.stateValue,
    );
    copy.closeValue = this.closeValue;
    copy.managedValue = this.managedValue;
    copy.pinnedValue = this.pinnedValue;
    copy.containerValue = this.containerValue;
    copy.terminalPanes = this.terminalPanes.clone();
    for (const agent of this.agentList) {
      copy.agentList.push(agent.clone());
    }
    return copy;
  }

  get location(): WorkspaceLocation {
    return this.locationValue;
  }

  /** What its own terminals are doing. See `terminalActivity.ts`. */
  get terminals(): TerminalPanes {
    return this.terminalPanes;
  }

  /**
   * The folder's path, wherever the folder is.
   *
   * Still here, and still the path and nothing else, because every reader that
   * wants a *name* wants this: the label, the tooltip, the basename, the
   * disambiguation. What used to also use it — "is this the same Workspace" —
   * asks `key` now, which is the only question a path stopped being able to
   * answer once a folder could be on another machine.
   */
  get root(): WorkspaceRoot {
    return this.locationValue.path;
  }

  /** What makes this Workspace this one. See `locationKey`. */
  get key(): string {
    return locationKey(this.locationValue);
  }

  get selectedPath(): DisplayPath {
    return this.selectedPathValue;
  }

  get repositoryId(): RepositoryId | undefined {
    return this.repositoryIdValue;
  }

  get state(): WorkspaceState {
    return this.stateValue;
  }

  get close(): WorkspaceClose {
    return this.closeValue;
  }

  /** Whether the orchestrator manages it. See `managedValue`. */
  get managed(): boolean {
    return this.managedValue;
  }

  /** Put it under the orchestrator's management, or take it out; whether anything changed. */
  setManaged(managed: boolean): boolean {
    if (this.managedValue === managed) return false;
    this.managedValue = managed;
    return true;
  }

  /** Whether the person opened it. See `pinnedValue`. */
  get pinned(): boolean {
    return this.pinnedValue;
  }

  /** Mark it as opened by the person; whether anything changed. */
  setPinned(pinned: boolean): boolean {
    if (this.pinnedValue === pinned) return false;
    this.pinnedValue = pinned;
    return true;
  }

  /** Its toolchain's container. See `containerValue`. */
  get container(): ContainerAttachment | undefined {
    return this.containerValue;
  }

  /**
   * Attach a container as its toolchain, or detach it (`undefined`);
   * whether anything changed. Its folder, key and machine stay as they are.
   */
  setContainer(next: ContainerAttachment | undefined): boolean {
    if (sameContainerAttachment(this.containerValue, next)) return false;
    this.containerValue = next;
    return true;
  }

  get agents(): readonly Agent[] {
    return this.agentList;
  }

  /**
   * An Agent is a process, and a process runs where the folder is.
   *
   * Which machine that is is no longer one of the terms. It used to be: an
   * Agent needed tmux and a PTY, and both of those were this Mac. They are the
   * Workspace's `Runtime` now (`main/runtime/`), so a Workspace on a host DevHub
   * can reach runs its Agents there, and a host it cannot reach reports *that*,
   * as a failure naming the host, rather than as a button that was never
   * offered. The two terms left are about the Workspace itself: whether it is
   * available, and whether it is on its way out.
   */
  get canCreateAgent(): boolean {
    return (
      isWorkspaceAvailable(this.stateValue) &&
      this.closeValue.kind !== "running"
    );
  }

  setRepositoryId(next: RepositoryId | undefined): boolean {
    if (this.repositoryIdValue === next) {
      return false;
    }
    this.repositoryIdValue = next;
    return true;
  }

  /**
   * Rebind an unavailable Workspace to a newly located canonical root while
   * preserving its WorkspaceId and its live Agents.
   */
  relocate(location: WorkspaceLocation, selectedPath: DisplayPath): void {
    this.locationValue = location;
    this.selectedPathValue = selectedPath;
    this.stateValue = AVAILABLE;
  }

  markUnavailable(reason: DiagnosticCode): boolean {
    const next: WorkspaceState = { kind: "unavailable", reason };
    if (sameWorkspaceState(this.stateValue, next)) {
      return false;
    }
    this.stateValue = next;
    return true;
  }

  markAvailable(): boolean {
    if (this.stateValue.kind === "available") {
      return false;
    }
    this.stateValue = AVAILABLE;
    return true;
  }

  /**
   * A close is starting. Whatever the last one said is no longer the news.
   *
   * A Workspace whose folder is gone can still be closed — closing is exactly
   * what a person does with a folder that is not coming back, and every step
   * of the close treats "already gone" as success.
   */
  beginClose(): boolean {
    if (this.closeValue.kind === "running") {
      throw invalid(DomainErrorCode.WorkspaceClosing);
    }
    return this.setClose({ kind: "running" });
  }

  /** A close stopped at this step, for this reason. Final for that attempt. */
  closeFailed(
    step: CloseStep,
    diagnostic: DiagnosticCode,
    detail?: string,
  ): boolean {
    return this.setClose({
      kind: "failed",
      step,
      diagnostic,
      ...(detail === undefined ? {} : { detail }),
    });
  }

  private setClose(next: WorkspaceClose): boolean {
    if (sameClose(this.closeValue, next)) return false;
    this.closeValue = next;
    return true;
  }

  agent(id: AgentId): Agent | undefined {
    return this.agentList.find((candidate) => candidate.id === id);
  }

  addAgent(agent: Agent): void {
    if (!this.canCreateAgent) {
      throw invalid(DomainErrorCode.WorkspaceUnavailable);
    }
    this.restoreAgent(agent);
  }

  restoreAgent(agent: Agent): void {
    if (agent.workspaceId !== this.id) {
      throw invalid(DomainErrorCode.AgentWorkspaceMismatch);
    }
    if (this.agent(agent.id)) {
      throw invalid(DomainErrorCode.DuplicateAgent);
    }
    this.agentList.push(agent);
  }

  removeAgent(id: AgentId): Agent | undefined {
    const index = this.agentList.findIndex((agent) => agent.id === id);
    return index < 0 ? undefined : this.agentList.splice(index, 1)[0];
  }

  /**
   * Put the Agents in the order a person arranged them.
   *
   * The list *is* the order — it is what the sidebar draws, what the Agent
   * cycles step, and what the state file writes out — so arranging Agents is
   * this and nothing else. There is no separate order to keep in step with the
   * list, and therefore no way for the two to disagree.
   *
   * The order given has to name exactly the Agents this workspace has. A
   * caller that computed it from a stale snapshot is a caller working from a
   * list that no longer exists, and quietly rearranging whatever overlaps
   * would put Agents somewhere nobody asked for.
   */
  reorderAgents(order: readonly AgentId[]): void {
    if (order.length !== this.agentList.length) {
      throw invalid(DomainErrorCode.UnknownAgent);
    }
    const moved: Agent[] = [];
    for (const id of order) {
      const agent = this.agent(id);
      if (!agent || moved.includes(agent)) {
        throw invalid(DomainErrorCode.UnknownAgent);
      }
      moved.push(agent);
    }
    this.agentList.length = 0;
    this.agentList.push(...moved);
  }
}

/**
 * The left-pane Navigation Context, and the whole of the selection.
 *
 * Scratch is not a kind of its own. It is a Workspace — today's daily folder —
 * and selecting it is selecting that Workspace; `AppModel.scratchWorkspaceId`
 * says which one it is.
 */
export type NavigationContext =
  | { readonly kind: "workspace"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "agent"; readonly agentId: AgentId }
  /**
   * The Orchestrator row, above Scratch: the board, and the orchestrator
   * agent beside it when one is assigned (`docs/orchestrator.md`). One of it,
   * so it carries nothing; which agent it shows is the model's
   * `orchestratorAgentId`.
   */
  | { readonly kind: "orchestrator" };

export function sameContext(
  left: NavigationContext,
  right: NavigationContext,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "workspace" && right.kind === "workspace") {
    return left.workspaceId === right.workspaceId;
  }
  if (left.kind === "agent" && right.kind === "agent") {
    return left.agentId === right.agentId;
  }
  return left.kind === "orchestrator" && right.kind === "orchestrator";
}

/**
 * Semantic DevHub surface identity. Provider and editor identifiers do not
 * cross this seam.
 *
 * There are two kinds, and there used to be five. A terminal is no longer a
 * DevHub Surface — it is the Workspace's editor area, a layout of PTYs — so a
 * pane's key (`page:` on the terminal wire it shares with the Agents)
 * names nothing the shell page can put on screen: a person selects the
 * Workspace, not one of its panes. Scratch's editor was the
 * third, `global-editor`, until Scratch became a Workspace with an editor
 * like any other.
 */
export type SurfaceKey =
  | { readonly kind: "workspace-editor"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "agent"; readonly agentId: AgentId };

export function surfaceKeyName(key: SurfaceKey): string {
  switch (key.kind) {
    case "workspace-editor":
      return `workspace-editor:${key.workspaceId}`;
    case "agent":
      return `agent:${key.agentId}`;
  }
}

/**
 * What the content area holds for the selected context.
 *
 * This is what the Activity ring became, and it is smaller than one on
 * purpose. A context no longer offers a choice of things to look at: a
 * Workspace *is* its tree of places, full width, and an Agent is a place in
 * it, focused (`docs/decisions/layout.md`). Nothing chooses, so nothing can be disabled,
 * and there is no state in which the selection and what is on screen disagree.
 *
 * `unavailable` carries no reason. The Workspace's own state is the reason and
 * is already in the snapshot beside this; a second copy would be a second
 * answer to "why can I not see it".
 */
export type SurfaceLayout =
  | { readonly kind: "editor"; readonly editor: SurfaceKey }
  /**
   * The orchestrator screen: the board, and the orchestrator agent beside
   * it — `undefined` while none is assigned, which is the board alone.
   */
  | { readonly kind: "orchestrator"; readonly agent: SurfaceKey | undefined }
  | { readonly kind: "unavailable" };

/** One input to the consolidated Workspace close inspection. */
export type ResourceInspection =
  | { readonly kind: "clean" }
  | { readonly kind: "busy"; readonly count: number }
  | {
      readonly kind: "unknown";
      readonly diagnostic: DiagnosticCode;
      /**
       * The one sentence that says *why*, when the diagnostic's stock words
       * leave the reader nowhere to go.
       *
       * A Workspace on another machine made this necessary. "Could not verify
       * terminal state", said three times about one unreachable host, names
       * neither the host nor the reason, and the person reading it cannot tell
       * a tmux that refused a command from a machine that is simply not there.
       * The diagnostic stays the category; this is the fact.
       */
      readonly reason?: string;
    };

export const CLEAN: ResourceInspection = { kind: "clean" };

export function busy(count: number): ResourceInspection {
  if (count === 0) {
    throw invalid(DomainErrorCode.InvalidBusyCount);
  }
  return { kind: "busy", count };
}

/**
 * What the Agents in a Workspace amount to, for a close.
 *
 * Only the ones stopping would interrupt are counted — `interruptsNothing` says
 * which, and it is the same predicate `Cmd+Q X` on a single Agent reads, so a
 * workspace full of idle Agents closes with no question and stops them on the
 * way out. Counting every Agent is what made "close this workspace" ask about
 * three Agents that were all sitting at a prompt.
 */
export function agentsInspection(
  agents: readonly Parameters<typeof interruptsNothing>[0][],
): ResourceInspection {
  const busyCount = agents.filter((agent) => !interruptsNothing(agent)).length;
  return busyCount === 0 ? CLEAN : busy(busyCount);
}

export function unknownResource(
  diagnostic: DiagnosticCode,
  reason?: string,
): ResourceInspection {
  return reason === undefined || reason.length === 0
    ? { kind: "unknown", diagnostic }
    : { kind: "unknown", diagnostic, reason };
}

/**
 * What a Workspace's workbench holds that a close would throw away.
 *
 * Its own type rather than a `ResourceInspection`, because the confirmation
 * says *which* — the tabs by name — and a count is not that. `unsaved` is
 * never empty: a workbench with nothing modified is `clean`. `unknown` is a
 * workbench whose answer could not be had, and is asked about, never read as
 * clean.
 */
export type UnsavedEditorsInspection =
  | { readonly kind: "clean" }
  | { readonly kind: "unsaved"; readonly tabs: readonly string[] }
  | {
      readonly kind: "unknown";
      readonly diagnostic: DiagnosticCode;
      readonly reason?: string;
    };

export function unsavedEditors(
  tabs: readonly string[],
): UnsavedEditorsInspection {
  return tabs.length === 0 ? { kind: "clean" } : { kind: "unsaved", tabs };
}

/**
 * The unsaved editors as one more resource the close counts, so that
 * consolidating them is the same rule as every other resource.
 */
function unsavedEditorsResource(
  inspection: UnsavedEditorsInspection,
): ResourceInspection {
  return inspection.kind === "unsaved"
    ? busy(inspection.tabs.length)
    : inspection;
}

/** Resource counts collected before a Workspace close confirmation. */
export interface CloseInspectionInputs {
  readonly agents: ResourceInspection;
  readonly terminalProcesses: ResourceInspection;
  readonly unsavedEditors: UnsavedEditorsInspection;
}

export const CLEAN_INSPECTION: CloseInspectionInputs = {
  agents: CLEAN,
  terminalProcesses: CLEAN,
  unsavedEditors: CLEAN,
};

/** Counted reasons shown in one destructive Workspace confirmation. */
export interface BusyReasons {
  readonly agents: number;
  readonly terminalProcesses: number;
  readonly unsavedEditors: number;
}

/** The only three consolidated close outcomes. */
export type CloseInspection =
  | { readonly kind: "clean" }
  | {
      readonly kind: "requires-confirmation";
      readonly reasons: BusyReasons;
      readonly unknownDiagnostics: readonly DiagnosticCode[];
    };

export const CLEAN_CLOSE_INSPECTION: CloseInspection = { kind: "clean" };

const INSPECTION_FIELDS = [
  "agents",
  "terminalProcesses",
  "unsavedEditors",
] as const;

export function consolidateCloseInspection(
  inputs: CloseInspectionInputs,
): CloseInspection {
  const resources: Record<
    (typeof INSPECTION_FIELDS)[number],
    ResourceInspection
  > = {
    ...inputs,
    unsavedEditors: unsavedEditorsResource(inputs.unsavedEditors),
  };
  const unknownDiagnostics: DiagnosticCode[] = [];
  for (const field of INSPECTION_FIELDS) {
    const check = resources[field];
    if (
      check.kind === "unknown" &&
      !unknownDiagnostics.includes(check.diagnostic)
    ) {
      unknownDiagnostics.push(check.diagnostic);
    }
  }
  const reasons: Record<(typeof INSPECTION_FIELDS)[number], number> = {
    agents: 0,
    terminalProcesses: 0,
    unsavedEditors: 0,
  };
  let anyBusy = false;
  for (const field of INSPECTION_FIELDS) {
    const check = resources[field];
    if (check.kind === "busy") {
      reasons[field] = check.count;
      anyBusy = true;
    }
  }
  if (!anyBusy && unknownDiagnostics.length === 0) {
    return CLEAN_CLOSE_INSPECTION;
  }
  return { kind: "requires-confirmation", reasons, unknownDiagnostics };
}

/**
 * The content-free projection the close confirmation renders. The UI shows
 * these states but never recomputes them.
 */
export interface CloseInspectionProjection extends CloseInspectionInputs {
  readonly workspaceId: WorkspaceId;
  readonly workspaceLabel: string;
}

export function closeInspectionProjection(
  workspace: WorkspaceId,
  workspaceLabel: string,
  inputs: CloseInspectionInputs,
): CloseInspectionProjection {
  return { workspaceId: workspace, workspaceLabel, ...inputs };
}
