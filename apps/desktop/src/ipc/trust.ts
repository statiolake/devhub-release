/**
 * Workspace trust as it crosses between main and the pages: the one batched
 * question (`trust-review`, drawn by the picker page) and the decisions the
 * Settings window lists, adds and revokes. Main decides (`main/agent/folderTrust.ts`);
 * these are only what it shows.
 *
 * Every path here is exactly what is trusted, on exactly the machine named:
 * a page draws them as they are and never shortens them, because "which
 * folder did I just trust" has to be answerable from the question itself.
 */

import type { RuntimeId } from "../model/domain.js";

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
 * - `granted-before`: a folder trusted before trust followed repositories,
 *   kept as exactly that folder.
 */
export type TrustFolderReason =
	| "not-a-repository"
	| "untracked"
	| "git-unavailable"
	| "granted-before";

/**
 * What one trust decision is about: a repository, one folder, or everything
 * under a folder.
 */
export type TrustUnitWire =
	| {
			readonly kind: "repository";
			readonly machine: RuntimeId;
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
			readonly machine: RuntimeId;
			readonly path: string;
			readonly reason: TrustFolderReason;
	  }
	| {
			/**
			 * Every repository and folder whose real path (symlinks resolved) is
			 * this folder or beneath it, on this machine only.
			 */
			readonly kind: "parent";
			readonly machine: RuntimeId;
			/** Real (symlinks resolved), absolute. */
			readonly path: string;
	  };

/** A value DevHub does not keep or show: an env value or argument that looks like a secret. */
export interface HiddenValueWire {
	readonly hidden: true;
	/** A salted hash of it, so a changed secret still changes the identity. */
	readonly hash: string;
}

/** What a package launcher's package resolved to, or why it could not be told. */
export type McpResolutionWire =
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
export type McpFileWire =
	| {
			readonly kind: "hashed";
			/** Real path (symlinks resolved). */
			readonly path: string;
			readonly sha256: string;
	  }
	| {
			readonly kind: "unresolved";
			readonly path: string;
			readonly reason: string;
	  };

/**
 * What one MCP server is trusted as: everything that decides what runs or
 * where it connects, and nothing secret.
 */
export interface McpIdentityWire {
	readonly transport: "stdio" | "http";
	/** stdio: the command as written. */
	readonly command?: string;
	readonly args?: readonly (string | HiddenValueWire)[];
	readonly cwd?: string;
	/** Its environment as the configuration gives it, secret-looking values hidden. */
	readonly env?: readonly {
		readonly name: string;
		readonly value: string | HiddenValueWire;
	}[];
	/** http: where it connects. */
	readonly url?: string;
	/** Header names; every header value is hidden. */
	readonly headers?: readonly {
		readonly name: string;
		readonly value: HiddenValueWire;
	}[];
	/** A well-known package launcher: the package it runs, and what that is. */
	readonly package?: {
		readonly launcher: string;
		readonly ecosystem: "npm" | "pypi" | "docker";
		/** As written: `@acme/docs@1.2.3`, `mcp-server-git==0.6.2`, `ghcr.io/acme/mcp:1`. */
		readonly spec: string;
		readonly name: string;
		/**
		 * Whether the spec names one exact release (an exact version, an image
		 * digest). An unpinned one is trusted as what it resolves to now, and
		 * asked about again when that changes.
		 */
		readonly pinned: boolean;
		readonly resolved: McpResolutionWire;
	};
	/** The program run, for a local path or a command found on PATH. */
	readonly binary?: McpFileWire;
	/** Script files named in the arguments (`node ./server.js`). */
	readonly files?: readonly McpFileWire[];
}

/** One MCP server a CLI would connect at start, as found in a project file. */
export interface McpServerWire {
	readonly name: string;
	/** The file that names it: absolute. */
	readonly file: string;
	readonly identity: McpIdentityWire;
}

/** One checkbox of the batched question. */
export type TrustItemWire =
	| {
			readonly kind: "unit";
			/** Identifies the checkbox: two Agents asking the same thing share one. */
			readonly key: string;
			readonly unit: TrustUnitWire;
			/** The folder an Agent is starting in, which made this asked. */
			readonly folder: string;
			/** That folder with its symlinks resolved: what a parent grant is matched by. */
			readonly realFolder: string;
			/**
			 * The folders a "trust everything under" can name instead, nearest
			 * first: `realFolder`'s ancestors, never `/`.
			 */
			readonly ancestors: readonly string[];
	  }
	| {
			readonly kind: "mcp-server";
			readonly key: string;
			readonly machine: RuntimeId;
			/** The folder an Agent is starting in. */
			readonly folder: string;
			readonly server: McpServerWire;
			/** A server of this name in this file was trusted before, as something else. */
			readonly changed: boolean;
			/**
			 * Whether a waiting Agent cannot start without it: its CLI cannot be
			 * started on only some of its servers. Otherwise an unchecked server
			 * is left out of that start, and the Agent starts without it.
			 */
			readonly required: boolean;
	  };

export interface TrustReviewEntryWire {
	readonly item: TrustItemWire;
	/** Who is waiting on it: the Agents' names. */
	readonly requesters: readonly string[];
}

/** Everything waiting for the person's trust, asked at once. */
export interface TrustReviewWire {
	readonly batchId: string;
	readonly entries: readonly TrustReviewEntryWire[];
	/** This computer's name, for the rows that are on it (`localMachineLabel`). */
	readonly hostname?: string;
}

/** What this computer is called wherever trust names a machine: one spelling. */
export function localMachineLabel(hostname: string | undefined): string {
	return hostname === undefined || hostname === ""
		? "This computer"
		: `This computer (${hostname})`;
}

/**
 * One checked row of the answer. `parent`, for a repository or folder row:
 * trust everything under that folder (one of the row's `ancestors`) instead
 * of the row alone.
 */
export interface TrustAnswerWire {
	readonly key: string;
	readonly parent?: string;
}

/** One remembered decision, as Settings lists it. */
export type TrustGrantWire =
	| {
			readonly kind: "unit";
			/** What revoking it names. */
			readonly id: string;
			readonly unit: TrustUnitWire;
			/** ISO 8601; null for a decision kept from before DevHub recorded when. */
			readonly grantedAt: string | null;
	  }
	| {
			readonly kind: "mcp-server";
			readonly id: string;
			readonly machine: RuntimeId;
			/** The name and file it was approved under. */
			readonly server: McpServerWire;
			readonly grantedAt: string | null;
	  }
	| {
			/**
			 * An approval of a folder's whole MCP and hook configuration, from
			 * before servers were trusted one by one. It becomes one grant per
			 * server the first time an Agent starts in that folder with the
			 * files as approved; until then it is kept as it was.
			 */
			readonly kind: "project-config";
			readonly id: string;
			readonly machine: RuntimeId;
			readonly folder: string;
			/** Null for an approval kept from before DevHub recorded what it was of. */
			readonly files: readonly string[] | null;
			readonly servers:
				| readonly {
						readonly name: string;
						readonly target: string;
						readonly file: string;
				  }[]
				| null;
			readonly grantedAt: string | null;
	  };

/** A machine Settings can add a parent grant on. */
export interface TrustMachineWire {
	readonly id: RuntimeId;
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

/** The Settings window's half: what is remembered, and taking it back. */
export interface TrustSettingsApi {
	list(): Promise<readonly TrustGrantWire[]>;
	/** Forget one decision; the list as it is after. Throws for an id not there. */
	revoke(id: string): Promise<readonly TrustGrantWire[]>;
	onChanged(listener: (grants: readonly TrustGrantWire[]) => void): () => void;
	/** The machines a parent grant can be added on: this Mac and the open SSH hosts. */
	machines(): Promise<readonly TrustMachineWire[]>;
	/** A folder of `machine` and its subfolders; `path` omitted: the home folder. */
	browse(machine: RuntimeId, path?: string): Promise<TrustFolderListingWire>;
	/** Trust everything under `path` on `machine`; the list as it is after. */
	trustParent(
		machine: RuntimeId,
		path: string,
	): Promise<readonly TrustGrantWire[]>;
}

export const TRUST_CHANNELS = {
	list: "devhub-settings:trust-list",
	revoke: "devhub-settings:trust-revoke",
	machines: "devhub-settings:trust-machines",
	browse: "devhub-settings:trust-browse",
	trustParent: "devhub-settings:trust-parent",
	changed: "devhub-settings:trust-changed",
} as const;
