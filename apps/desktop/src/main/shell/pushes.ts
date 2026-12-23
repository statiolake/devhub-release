/**
 * What main tells the window's document without being asked, and holds
 * nothing of. Nothing is told once the pages are closed (`lifecycle.ts`).
 * What stands is a state (`pageStates.ts`), which a phone may hear too.
 */

import type { Pushed } from "../../ipc/calls.js";
import { pagesClosed } from "./lifecycle.js";
import { toDocument } from "./shellWindow.js";

/** What main tells the document of its own accord. */
export class Pushes {
	/** What a family pushes (`ipc/calls.ts`). */
	tell<T>(push: Pushed<T>, payload: NoInfer<T>): void {
		// No page is drawn on once they are closed (`lifecycle.ts`); a failure
		// is said on the log by `Notices.report` instead.
		if (pagesClosed()) return;
		toDocument(push.channel, payload);
	}
}
