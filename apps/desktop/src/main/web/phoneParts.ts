/**
 * What the phone's page reaches of DevHub (`docs/web-ui.md`, "How the page
 * reaches DevHub"), made of the parts of DevHub that do it.
 */

import { endsPicker } from "../../ipc/workspaceOpening.js";
import { randomUUID } from "node:crypto";
import type { WorkspacePickerEvent } from "../../ipc/workspaceOpening.js";
import type { Config } from "../../model/config.js";
import { startWorkspacePicker } from "../shell/workspacePicker.js";
import { PHONE_PAGE_CALLS, PHONE_STREAM_CALLS } from "../../ipc/webWire.js";
import { PHONE_EDIT_CALLS } from "../../ipc/conversation.js";
import {
	NOT_A_PHONE_COMMAND,
	phoneCommandOf,
} from "../../model/phoneCommands.js";
import { electron } from "../electron.js";
import { answerCalls, pageIpcHandler, type PageAnswers } from "../pageIpc.js";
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

export interface PhoneParts {
	readonly links: Pick<DevhubLinks, "devhubLinkText">;
	/** As things are when a command is run. */
	readonly keys: () => ChordHost;
	readonly conversations: Pick<GuiConversations, "forPage" | "of" | "registry">;
	readonly engine: Pick<EngineClient, "attachPage" | "onRestarted">;
	readonly drafts: Pick<Drafts, "forPage">;
	readonly config: () => Config;
}

/**
 * Answers, from here on, what only the phone's page asks. `ipc` is
 * `phoneIpc()`, which no page of DevHub's reaches.
 */
export function answerPhone(
	ipc: PageAnswers,
	parts: PhoneParts,
): Pick<WebServerOptions, "handler" | "conversations"> {
	const conversations = followed(parts);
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
						if (endsPicker(event)) resolve(found);
					},
				);
			});
		},
		runCommandLine: async (line) => {
			const command = phoneCommandOf(line);
			if (command === undefined || command.opens !== undefined)
				return { kind: "refused", reason: NOT_A_PHONE_COMMAND };
			return (await runNamedCommand(parts.keys(), command.id)) ?? null;
		},
	});
	answerCalls(ipc, PHONE_STREAM_CALLS, {
		attach: (stream, agentId, lacks) =>
			conversations.attach(stream, agentId, lacks),
		detach: (stream, agentId) => {
			conversations.detach(stream, agentId);
		},
		streamAlive: (stream, question) => {
			stream.alive(question);
		},
	});
	answerCalls(ipc, PHONE_EDIT_CALLS, {
		startEditingPending: async (sessionId, agentId, pending) => {
			const its = await parts.conversations.of(agentId);
			await its.startEditingPending(
				pending,
				conversations.editor(sessionId, agentId),
			);
		},
		stopEditingPending: async (sessionId, agentId, pending) => {
			const its = await parts.conversations.of(agentId);
			await its.stopEditingPending(pending, heldEditor(sessionId));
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
