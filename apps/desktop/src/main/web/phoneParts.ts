/**
 * What the phone's page (`phonePage.ts`) reaches of DevHub: what answers its
 * calls (`webCalls.ts`), those only it asks among them (`ipc/webWire.ts`),
 * and the GUI conversations it follows (`webConversations.ts`), each made of
 * the parts of DevHub that do it.
 */

import { randomUUID } from "node:crypto";
import type { WorkspacePickerEvent } from "../../ipc/workspaceOpening.js";
import type { Config } from "../../model/config.js";
import { startWorkspacePicker } from "../shell/workspacePicker.js";
import { PHONE_PAGE_CALLS, PHONE_STREAM_CALLS } from "../../ipc/webWire.js";
import { PHONE_EDIT_CALLS } from "../../ipc/conversation.js";
import type { AgentId } from "../../model/ids.js";
import {
	NOT_A_PHONE_COMMAND,
	phoneCommandOf,
} from "../../model/phoneCommands.js";
import { electron } from "../electron.js";
import { answerCalls, type PageIpc, pageIpcHandler } from "../pageIpc.js";
import { InvariantViolation } from "../../model/invariant.js";
import { runNamedCommand, type ChordHost } from "../shell/keyboard.js";
import type { DevhubLinks } from "../shell/devhubLinks.js";
import type { GuiConversations } from "../shell/agentConversations.js";
import type { EngineClient } from "../agentEngine/client.js";
import type { Drafts } from "../drafts/drafts.js";
import {
	heldEditor,
	WebConversations,
	type EnginePortEnd,
} from "./webConversations.js";
import type { WebServerOptions } from "./webServer.js";

/** What of DevHub does what only the phone's page asks. */
export interface PhoneParts {
	readonly links: Pick<DevhubLinks, "devhubLinkText">;
	/** What a command acts through, as things are when it is run. */
	readonly keys: () => ChordHost;
	readonly conversations: Pick<GuiConversations, "forPage" | "of" | "registry">;
	readonly engine: Pick<EngineClient, "attachPage" | "onRestarted">;
	readonly drafts: Pick<Drafts, "forPage">;
	/** The settings as they are when asked. */
	readonly config: () => Config;
}

/**
 * Answers what only the phone's page asks, from here on; `ipc` is
 * `phoneIpc()`, which no page of DevHub's reaches. With it, what the phone's
 * server has to be given: what answers any of a phone's calls, and the
 * conversations its pages follow.
 */
export function answerPhone(
	ipc: Pick<PageIpc, "handle" | "on">,
	parts: PhoneParts,
): Pick<WebServerOptions, "handler" | "conversations"> {
	const conversations = followed(parts);
	/** Ends a phone's search under way: one runs at a time. */
	let stopFinding: (() => void) | undefined;
	answerCalls(ipc, PHONE_PAGE_CALLS, {
		earlier: (id, part) => conversations.earlier(id, part),
		devhubLinkText: (link, markdown) =>
			parts.links.devhubLinkText(link, markdown),
		findWorkspaces: (query) => {
			stopFinding?.();
			return new Promise((resolve) => {
				const found: WorkspacePickerEvent[] = [];
				stopFinding = startWorkspacePicker(
					parts.config(),
					query,
					randomUUID(),
					(event) => {
						found.push(event);
						if (event.kind === "completed" || event.kind === "cancelled")
							resolve(found);
					},
				);
			});
		},
		runCommandLine: async (line) => {
			const command = phoneCommandOf(line);
			// A sheet is the page's own to open.
			if (command === undefined || command.opens !== undefined)
				return { kind: "refused", reason: NOT_A_PHONE_COMMAND };
			return (await runNamedCommand(parts.keys(), command.id)) ?? null;
		},
	});
	answerCalls(ipc, PHONE_STREAM_CALLS, {
		attach: (stream, agentId, lacks) =>
			conversations.attach(stream, agentId as AgentId, lacks),
		detach: (stream, agentId) => {
			conversations.detach(stream, agentId as AgentId);
		},
		streamAlive: (stream, question) => {
			stream.alive(question);
		},
	});
	answerCalls(ipc, PHONE_EDIT_CALLS, {
		startEditingPending: async (session, agentId, pending) => {
			const its = await parts.conversations.of(agentId as AgentId);
			await its.startEditingPending(
				pending,
				conversations.editor(session, agentId as AgentId),
			);
		},
		stopEditingPending: async (session, agentId, pending) => {
			const its = await parts.conversations.of(agentId as AgentId);
			await its.stopEditingPending(pending, heldEditor(session));
		},
	});
	return {
		handler: (channel) => {
			const handler = pageIpcHandler(channel);
			if (handler === undefined)
				throw new InvariantViolation(`nothing answers ${channel}`);
			return handler as (event: never, ...args: unknown[]) => unknown;
		},
		conversations,
	};
}

/**
 * The GUI conversations as the phone follows them (`webConversations.ts`):
 * through main's own port to the engine.
 */
function followed({
	conversations,
	engine,
	drafts,
}: Pick<PhoneParts, "conversations" | "engine" | "drafts">): WebConversations {
	return new WebConversations({
		open: (agentId) => conversations.forPage(agentId),
		draft: (agentId) => drafts.forPage({ kind: "agent", agentId }),
		stopEditing: (agentId, by) =>
			conversations.registry.get(agentId)?.stopEditingAll(by),
		engine: {
			openPort: () => {
				const { port1, port2 } = new electron.MessageChannelMain();
				engine.attachPage(port1);
				return port2 as unknown as EnginePortEnd;
			},
			onReplaced: (listener) => {
				engine.onRestarted(listener);
			},
		},
	});
}
