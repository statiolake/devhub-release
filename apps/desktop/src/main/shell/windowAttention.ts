/**
 * The mark on the window that something waits for the person
 * (`docs/window-and-pages.md`, "Attention is the Dock"). The event itself, a
 * notification and a sound, is `systemNotifications.ts`'s.
 */

import type { DirectOf } from "../../model/drawnOrder.js";
import { electron } from "../electron.js";
import type { AppModel } from "../../model/appModel.js";
import { unreadByPerson } from "../../model/sidebarOrder.js";

export function owedLook(
	model: Pick<AppModel, "agents">,
	directOf: DirectOf,
): boolean {
	return model.agents.some(
		(agent) => unreadByPerson(agent, directOf(agent.id)) !== undefined,
	);
}

export interface AttentionDock {
	setBadge(text: string): void;
}

/** No count: all that is known is that something waits. */
const BADGE = "●";

/**
 * A state and not a pair of events: told all that can change the answer, so
 * that no badge outlives its reason.
 */
export class WindowAttention {
	private badged = false;

	constructor(private readonly dock: AttentionDock) {}

	observe(owed: boolean): void {
		if (owed === this.badged) return;
		this.dock.setBadge(owed ? BADGE : "");
		this.badged = owed;
	}
}

/**
 * `app.dock` is macOS only. Elsewhere the badge is a count, shown where the
 * desktop has a launcher that does (Unity's protocol); one Agent or more
 * waiting is `1`, as the bullet is one fact.
 */
export function platformDock(): AttentionDock {
	const dock = electron.app.dock;
	if (dock) return { setBadge: (text) => dock.setBadge(text) };
	return {
		setBadge: (text) => {
			electron.app.setBadgeCount(text === "" ? 0 : 1);
		},
	};
}
