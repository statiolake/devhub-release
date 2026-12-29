/**
 * The JavaScript worlds DevHub makes for itself in a browser tab's page: every
 * one is named here, made here, and kept from the Agents by this list
 * (`worlds.ts`), so none can be made that an Agent may join by its name. Such a
 * world shares the page's DOM and not its JavaScript: what DevHub runs there,
 * the page neither sees nor reaches.
 */

import { PROMPT_WORLD_NAME } from "../../ipc/tabPage.js";
import type { DevHubMethod } from "./debuggerMux.js";
import type { PageSender } from "./pagePoint.js";

/** What DevHub makes one for over the page's debugger, and its name. */
const MADE = {
	/** An element the person commented on is named and found (`elementFinder.ts`), and copies are stopped (`clipboardKept.ts`). */
	comments: "DevHub Comments",
	/** The fields of a login are found and focused (`loginFill.ts`). */
	fill: "devhub-fill",
} as const;

/** Every name an Agent may not join. */
export const DEVHUB_WORLDS: readonly string[] = [
	...Object.values(MADE),
	// The tab preload's, which borrows Chromium's `prompt` from it
	// (`preload/tabPage.ts`).
	PROMPT_WORLD_NAME,
];

/** The page's debugger as DevHub's own hand sends to it (`DebuggerMux.devhub`). */
export interface DevHubHand {
	readonly devhub: PageSender<DevHubMethod>;
}

/** That hand by itself, for what finds and measures things in the page. */
export function handOf(page: DevHubHand): PageSender<DevHubMethod> {
	return (method, params, cdpSession) =>
		page.devhub(method, params, cdpSession);
}

/** DevHub's world in the document a frame shows now: the one already there, else made. */
export async function devhubWorld(
	send: PageSender<DevHubMethod>,
	frameId: string,
	world: keyof typeof MADE,
): Promise<number> {
	const { executionContextId } = (await send("Page.createIsolatedWorld", {
		frameId,
		worldName: MADE[world],
	})) as { executionContextId: number };
	return executionContextId;
}
