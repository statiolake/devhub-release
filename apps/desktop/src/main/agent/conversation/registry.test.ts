/**
 * A conversation run in main tells whoever listens of the CLI session it
 * names, once per session: not again for a `session` event that changed
 * only its model or effort, again after `/resume` went on with another.
 */

import { describe, expect, it } from "vitest";
import {
	EMPTY_SESSION,
	type ConversationEvent,
} from "../../../model/conversation.js";
import type { AgentId } from "../../../model/domain.js";
import type { ConversationPublish } from "./conversation.js";
import type { ConversationHandle } from "./handle.js";
import { ConversationRegistry } from "./registry.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" as AgentId;

/** A handle that only starts: the registry reads nothing else of it here. */
const startOnly = { start: () => undefined } as unknown as ConversationHandle;

describe("ConversationRegistry", () => {
	it("tells the session a conversation's CLI names, once per session", () => {
		const registry = new ConversationRegistry();
		const named: [AgentId, string][] = [];
		registry.onSession((agentId, session) => named.push([agentId, session]));
		let publish: ConversationPublish | undefined;
		registry.open(AGENT, (given) => {
			publish = given;
			return startOnly;
		});
		const event = (one: ConversationEvent) => publish?.(1, one);
		// Before its CLI has named one: nothing.
		event({ type: "session", session: EMPTY_SESSION });
		event({
			type: "session",
			session: { ...EMPTY_SESSION, sessionId: "c-1" },
		});
		// The same session, its model said: not told again.
		event({
			type: "session",
			session: { ...EMPTY_SESSION, sessionId: "c-1", agentVersion: "2" },
		});
		// `/resume` went on with another.
		event({ type: "session-switched", session: "c-2" });
		expect(named).toEqual([
			[AGENT, "c-1"],
			[AGENT, "c-2"],
		]);
	});
});
