/**
 * `window.devhub.conversation`: the Agents page's way to a GUI Agent's
 * conversation. See `ipc/conversation.ts`.
 *
 * Events arrive for the whole page and are handed to the attachment of the
 * Agent they name. An event for an Agent this page has not attached is
 * dropped here, which is the only place that can know it.
 *
 * A conversation is attached over the page's port to the conversation engine
 * (`CONVERSATION_PORT_CHANNEL`): its snapshot and its events come from there,
 * never through main.
 */

import type { AgentId } from "../model/ids.js";
import { ipcRenderer } from "electron";
import {
	CONVERSATION_CALLS,
	CONVERSATION_PORT_CHANNEL,
	CONVERSATION_STREAM_CALLS,
	type ConversationApi,
	type ConversationAttachment,
	type ConversationEventBatch,
	type ConversationEventListener,
	type ConversationSnapshot,
} from "../ipc/conversation.js";
import type {
	EngineToPage,
	PageToEngine,
} from "../main/agentEngine/protocol.js";
import { familyBridge, type HostPort } from "./bridge.js";

const stream = familyBridge(CONVERSATION_STREAM_CALLS);
const listeners = new Map<AgentId, ConversationEventListener>();
const restarts = new Map<AgentId, () => void>();

const deliver = (batch: ConversationEventBatch) => {
	for (const [agentId, revision, event] of batch) {
		listeners.get(agentId)?.(revision, event);
	}
};

/** The page's port to the engine of `generation`, once main has handed one out. */
let engine: HostPort | undefined;
const portWaiters: (() => void)[] = [];
const attaching = new Map<
	number,
	{
		resolve: (snapshot: ConversationSnapshot) => void;
		reject: (error: Error) => void;
	}
>();
let nextAttach = 1;

ipcRenderer.on(
	CONVERSATION_PORT_CHANNEL,
	(event, { generation }: { generation: number }) => {
		const port = event.ports[0];
		if (port === undefined) return;
		engine?.port.close();
		engine = { port, generation };
		port.onmessage = ({ data }: MessageEvent<EngineToPage>) => {
			switch (data.type) {
				case "events":
					deliver(data.batch);
					return;
				case "attached":
					attaching.get(data.rid)?.resolve(data);
					attaching.delete(data.rid);
					return;
				case "attach-failed":
					attaching.get(data.rid)?.reject(new Error(data.message));
					attaching.delete(data.rid);
					return;
			}
		};
		port.start();
		for (const waiter of portWaiters.splice(0)) waiter();
	},
);

stream.restarted(() => {
	engine?.port.close();
	engine = undefined;
	// An attach the old engine had not answered is let go of, not failed:
	// its pane attaches again with the rest.
	attaching.clear();
	for (const restarted of [...restarts.values()]) restarted();
});

/** The port to the engine of `generation` or a later one, waited for if main's message is still on its way. */
async function portOf(generation: number): Promise<MessagePort> {
	while (engine === undefined || engine.generation < generation) {
		await new Promise<void>((resolve) => portWaiters.push(resolve));
	}
	return engine.port;
}

function toEngine(port: MessagePort, message: PageToEngine): void {
	port.postMessage(message);
}

/** The snapshot of a conversation the engine runs, asked of the engine. */
async function engineSnapshot(
	agentId: AgentId,
	generation: number,
): Promise<ConversationSnapshot> {
	const port = await portOf(generation);
	const rid = nextAttach++;
	return new Promise((resolve, reject) => {
		attaching.set(rid, { resolve, reject });
		toEngine(port, { type: "attach", agentId, rid });
	});
}

export const conversationApi: ConversationApi = {
	...familyBridge(CONVERSATION_CALLS),
	attach: async (agentId, onEvent, onRestarted) => {
		// Listening before asking: an event sent between reading the snapshot
		// and answering arrives before the answer, and the page drops it by
		// its revision rather than never seeing it.
		listeners.set(agentId, onEvent);
		restarts.set(agentId, onRestarted);
		try {
			const { port, ...rest } = await stream.attach(agentId);
			const snapshot = await engineSnapshot(agentId, port);
			return { ...snapshot, ...rest } satisfies ConversationAttachment;
		} catch (failure: unknown) {
			// Only its own: the pane may have attached anew meanwhile.
			if (listeners.get(agentId) === onEvent) {
				listeners.delete(agentId);
				restarts.delete(agentId);
			}
			throw failure;
		}
	},
	detach: async (agentId) => {
		listeners.delete(agentId);
		restarts.delete(agentId);
		if (engine !== undefined)
			toEngine(engine.port, { type: "detach", agentId });
		await stream.detach(agentId);
	},
};
