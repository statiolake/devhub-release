/**
 * The downloads of one Workspace's tabs, each followed until it ends, the
 * newest twenty: what the toolbar draws and `browser downloads` lists.
 */

import type { AgentId } from "../../model/ids.js";
import type { BrowserDownload } from "./types.js";

const KEPT = 20;

export class DownloadList {
	private readonly entries: BrowserDownload[] = [];
	private nextId = 1;

	constructor(private readonly changed: () => void) {}

	/** Oldest first. */
	all(): readonly BrowserDownload[] {
		return this.entries;
	}

	/**
	 * A download, followed until it ends; `waiting` while the person is asked
	 * whether it may go on. What this returns is told their answer: nothing
	 * for a yes, why for a no.
	 */
	track(
		item: Electron.DownloadItem,
		path: string,
		agentId: AgentId | undefined,
		refused?: string,
		asking?: boolean,
	): (failure?: string) => void {
		const id = this.nextId;
		this.nextId += 1;
		let failure = refused;
		let waiting = asking === true;
		const update = (): void => {
			const state = item.getState();
			const entry: BrowserDownload = {
				id,
				url: item.getURL(),
				path,
				state,
				received: item.getReceivedBytes(),
				total: item.getTotalBytes(),
				...(agentId === undefined ? {} : { agentId }),
				...(failure === undefined ? {} : { failure }),
				...(waiting && state === "progressing"
					? { waiting: true as const }
					: {}),
			};
			const index = this.entries.findIndex((one) => one.id === id);
			if (index < 0) this.entries.push(entry);
			else this.entries[index] = entry;
			if (this.entries.length > KEPT) this.entries.shift();
			this.changed();
		};
		update();
		item.on("updated", update);
		item.once("done", update);
		return (said) => {
			waiting = false;
			failure = said;
			update();
		};
	}
}
