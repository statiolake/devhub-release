/** A whole one of what `ipc/group.ts` declares, for the tests that make them. */

import { aWorkspaceId } from "../model/ids.testKit.js";
import type { GroupWire } from "./group.js";

/** A whole `GroupWire`: a test names what its case is about. */
export const aGroupWire = (over: Partial<GroupWire> = {}): GroupWire => ({
	workspaceId: aWorkspaceId("w1"),
	members: [],
	others: [],
	log: [],
	queue: [],
	held: [],
	left: 2,
	budget: 2,
	unread: true,
	...over,
});
