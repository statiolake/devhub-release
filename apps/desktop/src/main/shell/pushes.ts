/**
 * What main tells the window's document without being asked, and holds nothing
 * of. What stands is a state (`pageStates.ts`), which a phone may hear too.
 */

import type { Pushed } from "../../ipc/calls.js";
import { pagesClosed } from "./lifecycle.js";
import { toDocument } from "./shellWindow.js";

export class Pushes {
	tell<T>(push: Pushed<T>, payload: NoInfer<T>): void {
		if (pagesClosed()) return;
		toDocument(push.channel, payload);
	}
}
