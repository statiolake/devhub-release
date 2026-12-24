/** The host of an Agent on another machine, as the engine reaches it. */

import type { AgentId } from "../../model/ids.js";
import {
	type ConversationHost,
	handedOn,
	HOST_METHODS,
} from "../agent/conversation/conversationHost.js";
import { HostLink } from "../agent/conversation/hostLink.js";
import { openingFailure } from "../agent/conversation/hostFailure.js";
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
	let link: Promise<HostLink> | undefined;
	const linked = () =>
		(link ??= (async () => {
			const place = (await ask({
				kind: "journal",
			})) as JournalPlace;
			return new HostLink(
				brokeredRuntime(agentId, place.machine, streams, (question) =>
					ask(question),
				),
				place.directory,
			);
		})().catch((failure: unknown) => {
			// Asked again by the next attach rather than kept as the answer.
			link = undefined;
			throw openingFailure(failure);
		}));
	return {
		async *lines(fromOffset, cancel, following) {
			yield* (await linked()).lines(fromOffset, cancel, following);
		},
		...handedOn(HOST_METHODS, (method, args) =>
			ask({ kind: "host", method, args }),
		),
	};
}
