/** The host of an Agent on another machine, as the engine reaches it. */

import type { AgentId } from "../../model/ids.js";
import type { ConversationHost } from "../agent/conversation/conversationHost.js";
import { HostLink } from "../agent/conversation/hostLink.js";
import { openingFailure } from "../agent/conversation/hostFailure.js";
import { brokeredRuntime, StreamBroker } from "./brokeredRuntime.js";
import type { EngineQuestion, HostMethod, JournalPlace } from "./protocol.js";

/**
 * The host of an Agent on another machine: its journal followed here, over
 * main's runtime of that machine, and every other call main's.
 */
export function mainsHost(
	agentId: AgentId,
	streams: StreamBroker,
	ask: (question: EngineQuestion) => Promise<unknown>,
): ConversationHost {
	const host = <M extends HostMethod>(method: M) =>
		((...args: readonly unknown[]) =>
			ask({ kind: "host", method, args })) as ConversationHost[M];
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
		write: host("write"),
		keep: host("keep"),
		restart: host("restart"),
		sleep: host("sleep"),
		sentLog: host("sentLog"),
		journalSize: host("journalSize"),
		lastActivity: host("lastActivity"),
		markIdle: host("markIdle"),
		over: host("over"),
	};
}
