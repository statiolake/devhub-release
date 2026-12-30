/**
 * Workspace trust as it crosses between main and the pages: the one sheet
 * of questions (`trust-review`, drawn by the picker page) and the decisions the
 * Settings window lists, adds and revokes. What is trusted is the model's
 * (`model/trust.ts`); main decides (`main/trust/folderTrust.ts`).
 */

import type { WorkspaceId } from "../model/ids.js";
import type { KeptPermission } from "../model/sitePermissions.js";
import type { MachineFolder, MachineId } from "../model/machineId.js";
import type {
	CheckedTrust,
	TrustEntry,
	TrustGrant,
	TrustUnit,
	UntrustedFolder,
} from "../model/trust.js";
import { type Bridge, call, family, nothing, state } from "./calls.js";
import {
	kindsOf,
	machine,
	oneOf,
	optional,
	recordOf,
	takes,
	text,
	workspace,
} from "./takes.js";

/** As a page or the file of them gives it. */
export const trustUnit = kindsOf<TrustUnit, "kind">("kind", {
	repository: { machine, commonDir: text, worktree: text },
	folder: {
		machine,
		path: text,
		reason: oneOf("not-a-repository", "untracked", "git-unavailable"),
	},
	parent: { machine, path: text },
});

export interface TrustReviewWire {
	/** What the sheet's answer names. */
	readonly sheetId: string;
	readonly entries: readonly TrustEntry[];
	/** This computer's name, for the rows that are on it (`machineLabel`). */
	readonly hostname?: string;
}

export const checkedTrust = recordOf<CheckedTrust>({
	key: text,
	parent: optional(text),
});

/** As Settings lists it: about what is on a machine, or a site. */
export type TrustGrantWire = TrustGrant | SiteDecisionWire;

export interface SiteDecisionWire extends KeptPermission {
	readonly kind: "site";
	readonly id: string;
}

/** Its repository names programs DevHub's git does not use, for want of trust. */
export interface GitFolderWire extends MachineFolder {
	/** What names them: a key of git's configuration, or a hook. One at least. */
	readonly programs: readonly string[];
}

export interface TrustMachineWire {
	readonly id: MachineId;
	readonly label: string;
}

export interface TrustFolderListingWire {
	/** Its real path. */
	readonly path: string;
	/** Null at `/`. */
	readonly parent: string | null;
	/** Its subfolders' names, sorted. */
	readonly folders: readonly string[];
}

export const TRUST_CALLS = family(
	"trust",
	{
		onGrants: state<readonly TrustGrantWire[]>(),
		/** Throws for an id not there. */
		revoke: call<(id: string) => void>({ heard: takes(["id", text]) }),
		/** The machines a parent grant can be added on: this Mac and the open SSH hosts. */
		machines: call<() => readonly TrustMachineWire[]>({ heard: nothing }),
		/** `path` omitted: the home folder. */
		browse: call<(machine: MachineId, path?: string) => TrustFolderListingWire>(
			{ heard: takes(["machine", machine], ["path", optional(text)]) },
		),
		/** Trust everything under `path` on `machine`. */
		trustParent: call<(machine: MachineId, path: string) => void>({
			heard: takes(["machine", machine], ["path", text]),
		}),
		/** The open Workspaces that go without something for want of trust. */
		onUntrusted: state<readonly UntrustedFolder[]>(),
		/** `unit`, as shown; throws when it is another by now. */
		trustWaiting: call<(workspaceId: WorkspaceId, unit: TrustUnit) => void>({
			heard: takes(["workspaceId", workspace], ["unit", trustUnit]),
		}),
		onGitFolders: state<readonly GitFolderWire[]>(),
		/** Put to the person, on the trust sheet. */
		askGitFolder: call<(machine: MachineId, folder: string) => void>({
			heard: takes(["machine", machine], ["folder", text]),
		}),
	},
	"settings",
);

export type TrustSettingsApi = Bridge<typeof TRUST_CALLS>;
