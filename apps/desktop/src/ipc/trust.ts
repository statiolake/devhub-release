/**
 * Workspace trust as it crosses between main and the pages: the one sheet
 * of questions (`trust-review`, drawn by the picker page) and the decisions the
 * Settings window lists, adds and revokes. Main decides (`main/trust/folderTrust.ts`);
 * these are only what it shows.
 *
 * Every path here is exactly what is trusted, on exactly the machine named:
 * a page draws them as they are and never shortens them, because "which
 * folder did I just trust" has to be answerable from the question itself.
 */

import type { KeptPermission } from "../model/sitePermissions.js";
import { type MachineId } from "../model/machineId.js";
import type { ReachWire } from "./facts.js";
import { type Bridge, call, family, nothing, state } from "./calls.js";
import {
	either,
	flag,
	kinds,
	listOf,
	machine,
	oneOf,
	optional,
	record,
	type Taken,
	takes,
	text,
} from "./takes.js";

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
const trustFolderReason = oneOf(
	"not-a-repository",
	"untracked",
	"git-unavailable",
);
export type TrustFolderReason = Taken<typeof trustFolderReason>;

/**
 * What one trust decision is about: a repository, one folder, or everything
 * under a folder.
 */
export const trustUnit = kinds("kind", {
	repository: {
		machine,
		/**
		 * The repository's common git directory (`git rev-parse
		 * --git-common-dir`), which every worktree of it shares: what the
		 * decision is keyed by.
		 */
		commonDir: text,
		/**
		 * Where the repository is, for a person to recognise: the main
		 * worktree's folder, or the common directory itself for a bare
		 * repository or a submodule's.
		 */
		worktree: text,
	},
	folder: { machine, path: text, reason: trustFolderReason },
	/**
	 * Every repository and folder whose real path (symlinks resolved) is
	 * this folder or beneath it, on this machine only.
	 */
	parent: {
		machine,
		/** Real (symlinks resolved), absolute. */
		path: text,
	},
});
export type TrustUnitWire = Taken<typeof trustUnit>;

/** A value DevHub does not keep or show, or not all of it: it is a secret, or one is in it (`model/secretShapes.ts`). */
const hiddenValue = record({
	hidden: oneOf(true),
	/** A salted hash of it, so a changed secret still changes the identity. */
	hash: text,
	/** It without the secrets in it, where there is more to it than those. */
	shown: optional(text),
});
export type HiddenValueWire = Taken<typeof hiddenValue>;

const maybeHidden = either("text or a hidden value", text, hiddenValue);

/** What a package launcher's package resolved to, or why it could not be told. */
const mcpResolution = kinds("kind", {
	resolved: {
		/** The exact version, or the image, that runs. */
		version: text,
		/** npm's integrity, PyPI's sha256 of the release's files, or the image digest or id. */
		digest: text,
		/** Where it was read: `npm view`, `pypi.org`, the local image, the spec itself. */
		from: text,
	},
	unresolved: { reason: text },
});
export type McpResolutionWire = Taken<typeof mcpResolution>;

/** A file whose contents are part of a server's identity. */
const mcpFile = kinds("kind", {
	/** `path` is the real one (symlinks resolved). */
	hashed: { path: text, sha256: text },
	unresolved: { path: text, reason: text },
});
export type McpFileWire = Taken<typeof mcpFile>;

/**
 * What one MCP server is trusted as: everything that decides what runs or
 * where it connects, and nothing secret.
 */
const mcpIdentity = record({
	transport: oneOf("stdio", "http"),
	/** stdio: the command as written. */
	command: optional(maybeHidden),
	args: optional(listOf(maybeHidden)),
	cwd: optional(maybeHidden),
	/** Its environment as the configuration gives it. */
	env: optional(listOf(record({ name: text, value: maybeHidden }))),
	/** http: where it connects. */
	url: optional(maybeHidden),
	/** Header names; every header value is hidden. */
	headers: optional(listOf(record({ name: text, value: hiddenValue }))),
	/** A well-known package launcher: the package it runs, and what that is. */
	package: optional(
		record({
			launcher: text,
			ecosystem: oneOf("npm", "pypi", "docker"),
			/** As written: `@acme/docs@1.2.3`, `mcp-server-git==0.6.2`, `ghcr.io/acme/mcp:1`. */
			spec: text,
			name: text,
			/**
			 * Whether the spec names one exact release (an exact version, an image
			 * digest). An unpinned one is trusted as what it resolves to now, and
			 * asked about again when that changes.
			 */
			pinned: flag,
			resolved: mcpResolution,
		}),
	),
	/** The program run, for a local path or a command found on PATH. */
	binary: optional(mcpFile),
	/** What else its file says of it: each field DevHub does not know, as it stands. */
	also: optional(listOf(record({ name: text, value: maybeHidden }))),
	/** Script files its configuration names (`node ./server.js`). */
	files: optional(listOf(mcpFile)),
});
export type McpIdentityWire = Taken<typeof mcpIdentity>;

/** One MCP server a CLI would connect at start, as found in a project file. */
export const mcpServer = record({
	name: text,
	/** The file that names it: absolute. */
	file: text,
	identity: mcpIdentity,
});
export type McpServerWire = Taken<typeof mcpServer>;

/** What is done in a folder once it is trusted. */
export interface TrustBecauseWire {
	/** Absent where `reach` says all there is. */
	readonly purpose?: string;
	/** What that uses of the machine. */
	readonly reach: ReachWire;
}

/**
 * What goes on once it is trusted: a dev container's build is asked about, an
 * Agent starts, the language servers and the extensions run on the folder's
 * settings files, or DevHub's git runs the programs the repository names.
 */
export type TrustWaits = "build" | "agent" | "editor" | "git";

/** One thing the trust sheet asks about. */
export type TrustItemWire =
	| {
			readonly kind: "unit";
			/** Identifies the checkbox: two Agents asking the same thing share one. */
			readonly key: string;
			readonly unit: TrustUnitWire;
			/** The folder an Agent is starting in, or whose settings are to be read, which made this asked. */
			readonly folder: string;
			/** That folder with its symlinks resolved: what a parent grant is matched by. */
			readonly realFolder: string;
			/**
			 * The folders a "trust everything under" can name instead, nearest
			 * first: `realFolder`'s ancestors, never `/`.
			 */
			readonly ancestors: readonly string[];
			/** What is done there once it is trusted, when who asks says it: one of each who does. */
			readonly because?: readonly TrustBecauseWire[];
	  }
	| {
			readonly kind: "mcp-server";
			readonly key: string;
			readonly machine: MachineId;
			/** The folder an Agent is starting in. */
			readonly folder: string;
			readonly server: McpServerWire;
			/**
			 * What a server of this name in this file was last trusted as, when
			 * that was something else. Absent: none was.
			 */
			readonly was?: McpIdentityWire;
			/**
			 * Whether a waiting Agent cannot start without it: its CLI cannot be
			 * started on only some of its servers. Otherwise an unchecked server
			 * is left out of that start, and the Agent starts without it.
			 */
			readonly required: boolean;
	  };

/** Who asks for trust, by the name the person knows it by, and what waits for it: an Agent's start says which Agent. */
export type TrustAsker = { readonly name: string } & (
	| { readonly waits: "agent"; readonly agentId: string }
	| { readonly waits: Exclude<TrustWaits, "agent"> }
);

export interface TrustReviewEntryWire {
	readonly item: TrustItemWire;
	/** Who is waiting on it: the Agents, the Editor, or a build; and for what. */
	readonly requesters: readonly TrustAsker[];
}

/** Everything waiting for the person's trust, asked at once. */
export interface TrustReviewWire {
	/** The sheet it is on: what its answer names. */
	readonly sheetId: string;
	readonly entries: readonly TrustReviewEntryWire[];
	/** This computer's name, for the rows that are on it (`machineLabel`). */
	readonly hostname?: string;
}

/**
 * One checked row of the answer. `parent`, for a repository or folder row:
 * trust everything under that folder (one of the row's `ancestors`) instead
 * of the row alone.
 */
export const trustAnswer = record({ key: text, parent: optional(text) });
export type TrustAnswerWire = Taken<typeof trustAnswer>;

/** One remembered decision, as Settings lists it: about what is on a machine, or a site. */
export type TrustGrantWire = MachineGrantWire | SiteDecisionWire;

/** A decision about what an Agent runs with on a machine (`main/trust/folderTrust.ts`). */
export type MachineGrantWire =
	| {
			readonly kind: "unit";
			/** What revoking it names. */
			readonly id: string;
			readonly unit: TrustUnitWire;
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
			readonly id: string;
			readonly machine: MachineId;
			/** The name and file it was approved under. */
			readonly server: McpServerWire;
			readonly grantedAt: string | null;
	  };

/**
 * Whether everything under `path` can be trusted at once: a folder by its
 * whole path, and never `/`, which would be a whole machine.
 */
export function canBeParent(path: string): boolean {
	return path.startsWith("/") && path !== "/";
}

/** An answer the person gave a site for good (`model/sitePermissions.ts`). */
export interface SiteDecisionWire extends KeptPermission {
	readonly kind: "site";
	readonly id: string;
}

/** What a Workspace goes without, for want of a folder's trust: one of `files`, `servers` and `extensions` at least. */
export interface UntrustedFolderWire {
	readonly workspace: string;
	readonly folder: string;
	/** It is the Workspace's own; else another repository's, which a file open there is in (`servers` alone wait for it). */
	readonly own: boolean;
	/** Its own settings files that are there and not read (`SettingsLayer.fileName`). */
	readonly files: readonly string[];
	/** The language servers a document of it wanted that do not start, by name. */
	readonly servers: readonly string[];
	/** The extensions whose part there does not start, by their titles. */
	readonly extensions: readonly string[];
	/** What to trust for them, and the folder with its symlinks resolved; or why that cannot be told. */
	readonly trust:
		| { readonly unit: TrustUnitWire; readonly realFolder: string }
		| { readonly unknown: string };
}

/** A folder whose repository names programs DevHub's git does not use, for want of trust. */
export interface GitFolderWire {
	readonly machine: MachineId;
	readonly folder: string;
	/** What names them: a key of git's configuration, or a hook. One at least. */
	readonly programs: readonly string[];
}

/** A machine Settings can add a parent grant on. */
export interface TrustMachineWire {
	readonly id: MachineId;
	readonly label: string;
}

/** One folder of a machine, as the Settings folder picker lists it. */
export interface TrustFolderListingWire {
	/** Real path of the folder listed. */
	readonly path: string;
	/** Its parent, or null at `/`. */
	readonly parent: string | null;
	/** Its subfolders' names, sorted. */
	readonly folders: readonly string[];
}

/** What the Settings window asks of trust: what is remembered (of sites too), and taking it back. */
export const TRUST_CALLS = family(
	"trust",
	{
		/** What is remembered. */
		onGrants: state<readonly TrustGrantWire[]>(),
		/** Forget one decision. Throws for an id not there. */
		revoke: call<(id: string) => void>({ heard: takes(["id", text]) }),
		/** The machines a parent grant can be added on: this Mac and the open SSH hosts. */
		machines: call<() => readonly TrustMachineWire[]>({ heard: nothing }),
		/** A folder of `machine` and its subfolders; `path` omitted: the home folder. */
		browse: call<(machine: MachineId, path?: string) => TrustFolderListingWire>(
			{ heard: takes(["machine", machine], ["path", optional(text)]) },
		),
		/** Trust everything under `path` on `machine`. */
		trustParent: call<(machine: MachineId, path: string) => void>({
			heard: takes(["machine", machine], ["path", text]),
		}),
		/** The open Workspaces that go without something for want of trust. */
		onUntrusted: state<readonly UntrustedFolderWire[]>(),
		/** Trust what `workspace` waits for: `unit`, as shown; throws when it is another by now. */
		trustWaiting: call<(workspace: string, unit: TrustUnitWire) => void>({
			heard: takes(["workspace", text], ["unit", trustUnit]),
		}),
		/** The folders whose repository's own programs DevHub's git does not use. */
		onGitFolders: state<readonly GitFolderWire[]>(),
		/** Put whether one of them is trusted to the person, on the trust sheet. */
		askGitFolder: call<(machine: MachineId, folder: string) => void>({
			heard: takes(["machine", machine], ["folder", text]),
		}),
	},
	"settings",
);

/** Trust as the Settings page reaches it: `window.devhubSettings.trust`. */
export type TrustSettingsApi = Bridge<typeof TRUST_CALLS>;
