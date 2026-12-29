/**
 * DevHub's directories under a machine's `$HOME`: what there is, and what
 * each is called. Every path here is relative to that home, with `/`.
 *
 * Two, because they end differently. `~/.devhub` holds what a running
 * DevHub is using (scripts, sockets, secrets on their way, an Agent's
 * host): each owner sweeps its own. `~/.devhub-server` holds what was
 * delivered, by version or digest: it is only added to, and may be deleted
 * whole while no DevHub is connected.
 *
 * `.devhub` in a Workspace (`model/devhubFolder.ts`) is spelled the same and
 * is another thing: a folder of the repository's.
 */

import {
	workspaceLocation,
	type WorkspaceLocation,
} from "../../model/location.js";
import { homedir } from "node:os";
import type { HostTool } from "./toolDelivery.js";

const LIVE = ".devhub";
const DELIVERED = ".devhub-server";

/** Both, whole. */
export const HOME_DIRECTORIES = [LIVE, DELIVERED] as const;

export const LIVE_DIRECTORY = {
	/** The `devhub` shim, the control socket and the skill of each profile that reaches the machine. */
	terminal: `${LIVE}/terminal`,
	/** Launch scripts and tmux's config (`Runtime.scratchDirectory`). */
	scratch: `${LIVE}/tmp`,
	/** A secret between its writing and its one reading (`secrets/secretLaunch.ts`). */
	secrets: `${LIVE}/secrets`,
	/** The GUI Agents' hosts of one profile (`agent/conversation/hostCommand.ts`). */
	agents: (profileTag: string) => `${LIVE}/agents-${profileTag}`,
	/** This machine's sockets of one profile, when its data folder's path is too long (`socketDirectory.ts`). */
	sockets: (folder: string, profileTag: string) =>
		`${LIVE}/${folder}/${profileTag}`,
} as const;

/** What is delivered beside the tools, each into versions of its own. */
type DeliveredPart =
	| "extension-host"
	| "extensions"
	| "language-servers"
	| "python";

/** Where the versions of `what` go on a machine. */
export function deliveredDirectory(what: HostTool | DeliveredPart): string {
	return `${DELIVERED}/${what}`;
}

/** This machine's home, as a Workspace is said to be somewhere: where what no Workspace asks for runs. */
export const homeLocation = (): WorkspaceLocation =>
	workspaceLocation({ kind: "local", path: homedir() });
