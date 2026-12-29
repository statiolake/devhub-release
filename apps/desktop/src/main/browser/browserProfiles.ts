/**
 * The profiles the browsers' tabs are in: the kept one the person signs in
 * with, shared by every Workspace; each secret container's; each trusted
 * folder's (`localFiles.ts`). Every one asks and downloads the same way; only
 * the kept one remembers anything, and only a folder's opens a file.
 */

import type { WorkspaceId } from "../../model/ids.js";
import { electron } from "../electron.js";
import { siteTouches, type TouchedSites } from "./documentGuard.js";
import { localPartition, refuseFiles, serveFolder } from "./localFiles.js";
import {
	BROWSER_PARTITION,
	browserSession,
	handlePermissions,
	saveDownloads,
	type BrowserSessionHooks,
} from "./session.js";
import type { BrowserProfile } from "./tabContainers.js";

export class BrowserProfiles {
	private keptSession: Electron.Session | undefined;
	private nextSecret = 0;
	/** The local folders' profiles, by partition: each is set up once. */
	private readonly folders = new Map<
		string,
		{ readonly session: Electron.Session; readonly root: string }
	>();

	constructor(
		private readonly hooks: BrowserSessionHooks,
		private readonly touched: TouchedSites,
	) {}

	/** The kept profile, made the first time it is needed. */
	kept(): Electron.Session {
		if (this.keptSession === undefined) {
			this.keptSession = browserSession(this.hooks);
			siteTouches(this.keptSession).rememberedIn(this.touched);
		}
		return this.keptSession;
	}

	/** The full session's profile, as tabs are made in it. */
	full(): BrowserProfile {
		return { session: this.kept(), partition: BROWSER_PARTITION };
	}

	/**
	 * The profile of a Workspace's secret container. A partition of its own
	 * every time: a number that comes back (its container went with its last
	 * tab) must not meet its old storage's asynchronous clearing, which would
	 * wipe a sign-in made in the new one.
	 */
	secret(workspaceId: WorkspaceId, container: number): BrowserProfile {
		this.nextSecret += 1;
		const partition = `devhub-secret-${String(this.nextSecret)}-${workspaceId}-${String(container)}`;
		const session = electron.session.fromPartition(partition);
		this.configure(session);
		refuseFiles(session);
		return { session, partition };
	}

	/**
	 * The profile of the local folder at real path `root` (`localFiles.ts`):
	 * in memory, as a secret container's, asking as it does, and serving
	 * `file:` inside the folder only.
	 */
	folder(root: string): BrowserProfile {
		const partition = localPartition(root);
		let session = this.folders.get(partition)?.session;
		if (session === undefined) {
			session = electron.session.fromPartition(partition);
			this.configure(session);
			serveFolder(session, root);
			this.folders.set(partition, { session, root });
		}
		return { session, partition };
	}

	/** What an in-memory profile is: the kept one's agent and fixed answers, nothing remembered for good. */
	private configure(session: Electron.Session): void {
		session.setUserAgent(this.kept().getUserAgent());
		saveDownloads(session, this.hooks.downloads);
		handlePermissions(
			session,
			this.hooks.askPermission,
			(contents, permission, origin) =>
				contents === null
					? undefined
					: this.hooks.heldPermission(contents, permission, origin),
			this.hooks.outside,
		);
	}
}
