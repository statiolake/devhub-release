import { aWorkspaceId } from "../model/ids.testKit.js";
import type { GroupWire } from "./group.js";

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
