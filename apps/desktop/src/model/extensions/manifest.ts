/**
 * An extension's manifest once it is checked (`docs/extensions.md`, "The
 * extension mechanism"), and which of its parts an event starts. Main, the
 * broker, the hosts and the pages read it; `manifestShape.ts` declares its
 * fields, and `manifestCheck.ts` makes it.
 */

import { everyOf } from "../everyOf.js";
import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import { isWithin } from "../pathWithin.js";
import { WORKSPACE_SIDES } from "../workspaceFile.js";
import type {
  command,
  fileTreeEntry,
  manifest,
  nodeFlags,
  part,
  server,
  taskEntry,
} from "./manifestShape.js";
import type { ShapeOf } from "./shape.js";

/** The manifest's file, at the top of an extension's asset and of its unpacked directory. */
export const MANIFEST_FILE = "manifest.json";

/** Every role a part can have (`docs/extensions.md`, "Roles"). */
export const PART_ROLES = everyOf<PartRole>()(["ui", ...WORKSPACE_SIDES]);

/**
 * What starts a part (`docs/extensions.md`, "Activation and
 * processes"). `page` (its page opened) and `command` (one of its commands
 * run) are every extension's, implied; a manifest lists only what must
 * start it before it is used (`DeclaredActivationEvent`).
 */
export type ActivationEvent = "page" | "command" | DeclaredActivationEvent;

/**
 * What a manifest's `activation` lists: what starts an extension earlier
 * than its first use. None: it starts when its page is opened or one of
 * its commands runs, and not before.
 */
export type DeclaredActivationEvent = "startup" | `language:${string}`;

/** The language whose first file is the event; undefined: it is no language's. */
export function languageOf(event: string): string | undefined {
  const LANGUAGE = "language:";
  return event.startsWith(LANGUAGE) ? event.slice(LANGUAGE.length) : undefined;
}

// The variables a manifest's words may have. Main and the hosts fill them.
/** The Workspace's folder, in the place of the part that says it. */
export const WORKSPACE_FOLDER = "${root}";
/** The extension's directory, there. */
export const EXTENSION_DIRECTORY = "${extension}";
/** A server's program that is DevHub's Node. */
export const NODE_PROGRAM = "${node}";
/** `fs.read`'s whole entry for the folder's git directories (`NodeFlags`). */
export const GIT_DIRECTORIES = "${git}";

/** DevHub's own version. */
export const DEVHUB_VERSION = "${devhub.version}";
/** The extension's (its manifest's `version`). */
export const EXTENSION_VERSION = "${extension.version}";

/** `word` with the two directories it may start with or hold filled in. */
export function placeWord(
  word: string,
  at: { readonly root: string; readonly extension: string },
): string {
  return word
    .replaceAll(WORKSPACE_FOLDER, at.root)
    .replaceAll(EXTENSION_DIRECTORY, at.extension);
}

/**
 * The variables a server's `initializationOptions` and `settings` may name
 * in their strings, filled by main: DevHub's version and the extension's
 * (its manifest's `version`). Copilot's `editorInfo` is DevHub's.
 */
export const SERVER_OPTION_VARIABLES = [
  DEVHUB_VERSION,
  EXTENSION_VERSION,
] as const;

/** What a part's process may do (`nodeFlags`). */
export type NodeFlags = ShapeOf<typeof nodeFlags>;

/** A language server a part declares (`server`). */
export type ServerDeclaration = ShapeOf<typeof server>;

export type PartManifest = ShapeOf<ReturnType<typeof part>>;

export type TaskEntryManifest = ShapeOf<typeof taskEntry>;

export type FileTreeEntryManifest = ShapeOf<typeof fileTreeEntry>;

/** What the row a `command.fileTree` entry is offered on must be. */
export const FILE_TREE_PATH_IS = ["file", "folder"] as const;

/** Whether a `command.fileTree` entry is offered on a row (a folder or not). */
export function fileTreeEntryHolds(
  entry: FileTreeEntryManifest,
  folder: boolean,
): boolean {
  const is = entry.when?.pathIs;
  return is === undefined || (is === "folder") === folder;
}

/**
 * What a task must have for a `command.task` entry to be offered on it:
 * a Workspace (one of its Agents' is open) or a pull request.
 */
export const TASK_HAS = ["workspace", "pr"] as const;

/** The key of a task's popover that goes to the task's first Workspace. */
export const TASK_WORKSPACE_KEY = "t";

/**
 * The keys a task's action area holds itself (`t`: its Workspace), which an
 * entry's `key` may not take.
 */
export const RESERVED_TASK_KEYS: readonly string[] = [TASK_WORKSPACE_KEY];

/** The manifest as `manifestShape.ts` declares it, checked: the command's part is always said. */
export interface ExtensionManifest
  extends Omit<ShapeOf<typeof manifest>, "command"> {
  readonly command?: ShapeOf<typeof command> & { readonly part: PartRole };
}

/**
 * The parts an activation event starts: `page` the ui part, of every
 * extension with a page; `command` the command's part, of every extension
 * with a command; `language:<id>` the parts whose servers take that
 * language, else every part, and `startup` every part, of an extension
 * whose manifest lists that event.
 */
export function partsForEvent(
  manifest: ExtensionManifest,
  event: ActivationEvent,
): readonly PartRole[] {
  const present = rolesOf(manifest);
  if (event === "page") return manifest.page && manifest.parts.ui ? ["ui"] : [];
  if (event === "command")
    return manifest.command ? [manifest.command.part] : [];
  if (!manifest.activation.includes(event)) return [];
  const language = languageOf(event);
  if (language === undefined) return present;
  const serving = present.filter((role) =>
    manifest.parts[role]?.servers.some((server) =>
      server.languages.includes(language),
    ),
  );
  return serving.length > 0 ? serving : present;
}

/**
 * Whether a part can run the code of the Workspace's folder, by what it
 * declares: it is given the folder (`root`, as its place names it; a path of
 * `node.fs` in it, around it, or its git directories), and it starts programs
 * (`node.exec`, or the terminal). Such a part starts only where the folder is
 * trusted, as a language server does; one that only reads and draws, or that
 * starts programs with nothing of the folder, starts anywhere.
 */
export function runsFolderCode(part: PartManifest, root: string): boolean {
  const { node } = part;
  if (node === undefined) return false;
  const given = [...node.fs.read, ...node.fs.write].some(
    (path) =>
      path === GIT_DIRECTORIES ||
      path.startsWith(WORKSPACE_FOLDER) ||
      isWithin(path, root) ||
      isWithin(root, path),
  );
  return (
    given && (node.exec.length > 0 || part.capabilities.includes("terminal"))
  );
}

/** The parts `manifest` has, by their roles, in the roles' order. */
export function rolesOf(
  manifest: Pick<ExtensionManifest, "parts">,
): readonly PartRole[] {
  return PART_ROLES.filter((role) => manifest.parts[role] !== undefined);
}
