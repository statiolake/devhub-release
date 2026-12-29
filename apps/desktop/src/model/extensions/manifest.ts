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
  paletteEntry,
  taskEntry,
} from "./manifestShape.js";
import type { ShapeOf } from "./shape.js";
import { goesUp, joinPath, tidyPath } from "../pathNames.js";

/** The manifest's file, at the top of an extension's asset and of its unpacked directory. */
export const MANIFEST_FILE = "manifest.json";

/** One version of an extension: its repository's release of a tag. */
export interface ExtensionRelease {
  /** `owner/repo`: the extension's key wherever it is named. */
  readonly repository: string;
  readonly tag: string;
}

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

/** The two directories a manifest's words may name, where its part runs. */
export interface PlaceDirectories {
  /** The Workspace's folder. */
  readonly root: string;
  /** The extension's unpacked directory. */
  readonly extension: string;
}

/** `word` with the two directories it may start with or hold filled in. */
export function placeWord(word: string, at: PlaceDirectories): string {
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

export type PaletteEntryManifest = ShapeOf<typeof paletteEntry>;
export type TaskEntryManifest = ShapeOf<typeof taskEntry>;

export type FileTreeEntryManifest = ShapeOf<typeof fileTreeEntry>;

/** An extension's entries of one place of `command`, as that place offers them. */
export interface ExtensionEntries<Entry> {
  readonly repository: string;
  readonly entries: readonly Entry[];
}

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

/** Whether `part` declares the language server `server`. */
export function declaresServer(
  part: PartManifest | undefined,
  server: string,
): boolean {
  return part?.servers.some((one) => one.id === server) ?? false;
}

/** Whether a declared absolute `path`, however it is spelled, is in `root` or around it; from a `*` on it is whatever starts so, as Node reads it. */
function reachesInto(path: string, root: string): boolean {
  const star = path.indexOf("*");
  const start = star < 0 ? path : path.slice(0, star);
  const at = tidyPath(start);
  return (
    isWithin(at, root) ||
    isWithin(root, at) ||
    // `/a/b*` starts `/a/bc` too; `/a/b/*` does not.
    (star >= 0 && !start.endsWith("/") && root.startsWith(at))
  );
}

/** Where a path a part is granted is, as its machine says. */
export interface GrantedPlace {
  /** It is in the Workspace's folder, by its text, its real place or a link it passes. */
  readonly inFolder: boolean;
  /** Its real place, where it is a folder that is there. */
  readonly at?: string;
}

/** Where `paths` are on the part's machine, seen from the Workspace's folder; undefined: that cannot be told. */
export type GrantedPlaces = (
  paths: readonly string[],
) => Promise<readonly GrantedPlace[] | undefined>;

/** A declared absolute path cut before the name a `*` of it is in: the folder that is asked about, and the rest. */
function askable(path: string): readonly [folder: string, rest: string] {
  const star = path.indexOf("*");
  if (star < 0) return [path, ""];
  const cut = path.lastIndexOf("/", star);
  return [path.slice(0, cut) || "/", path.slice(cut + 1)];
}

/**
 * Whether a part can run the code of the Workspace's folder, by what it
 * declares: it is given the folder (`root`, as its place names it; a path of
 * `node.fs` in it, around it, or its git directories), and it starts programs
 * (`node.exec`, or the terminal). Such a part starts only where the folder is
 * trusted, as a language server does; one that only reads and draws, or that
 * starts programs with nothing of the folder, starts anywhere.
 *
 * A path whose text does not say so is asked about on its machine (`placesOf`,
 * whose rule is `main/trust/programPlaces.ts`'s); where that cannot be told,
 * it counts as in the folder. The extension's own directory
 * is DevHub's, wherever it is.
 */
export async function runsFolderCode(
  part: PartManifest,
  root: string,
  placesOf: GrantedPlaces,
): Promise<boolean> {
  const { node } = part;
  if (
    node === undefined ||
    (node.exec.length === 0 && !part.capabilities.includes("terminal"))
  )
    return false;
  const given = [...new Set([...node.fs.read, ...node.fs.write])];
  if (
    given.some(
      (path) =>
        path === GIT_DIRECTORIES ||
        path.includes(WORKSPACE_FOLDER) ||
        // Where a `..` leads is the file system's to say.
        goesUp(path) ||
        reachesInto(path, root),
    )
  )
    return true;
  const elsewhere = given
    .filter((path) => !isWithin(path, EXTENSION_DIRECTORY))
    .map(askable);
  if (elsewhere.length === 0) return false;
  const [folder, ...places] =
    (await placesOf([root, ...elsewhere.map(([path]) => path)])) ?? [];
  const real = folder?.at;
  return (
    real === undefined ||
    places.some(
      ({ inFolder, at }, index) =>
        inFolder ||
        (at !== undefined &&
          reachesInto(joinPath(at, elsewhere[index]![1]), real)),
    )
  );
}

/** The parts `manifest` has, by their roles, in the roles' order. */
export function rolesOf(
  manifest: Pick<ExtensionManifest, "parts">,
): readonly PartRole[] {
  return PART_ROLES.filter((role) => manifest.parts[role] !== undefined);
}
