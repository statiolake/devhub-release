/** The host of an Agent on another machine, as the engine reaches it. */

import type { AgentId } from "../../model/ids.js";
import {
	type ConversationHost,
	handedOn,
	HOST_METHODS,
	openedOnce,
} from "../agent/conversation/conversationHost.js";
import { HostLink } from "../agent/conversation/hostLink.js";
import { brokeredRuntime, StreamBroker } from "./brokeredRuntime.js";
import type { EngineQuestion, JournalPlace } from "./protocol.js";

/**
 * The host of an Agent on another machine: its journal followed here, over
 * main's runtime of that machine, and every other call main's.
 */
export function mainsHost(
	agentId: AgentId,
	streams: StreamBroker,
	ask: (question: EngineQuestion) => Promise<unknown>,
): ConversationHost {
	const linked = openedOnce(async () => {
		const place = (await ask({
			kind: "journal",
		})) as JournalPlace;
		return new HostLink(
			brokeredRuntime(agentId, place.machine, streams, (question) =>
				ask(question),
			),
			place.directory,
		);
	});
	return {
		async *lines(fromOffset, cancel, following) {
			yield* (await linked()).lines(fromOffset, cancel, following);
		},
		...handedOn(HOST_METHODS, (method, args) =>
			ask({ kind: "host", method, args }),
		),
	};
}
