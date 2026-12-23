/**
 * What a page asked to be done (`INTENT_CALLS`, `PHONE_INTENT_CALLS`): the
 * window's or a phone's, taken to the model and answered with how it settled.
 */

import {
	type AppOutcomeWire,
	INTENT_CALLS,
	PHONE_INTENT_CALLS,
	type PageIntent,
} from "../../ipc/appShell.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import type { Arrivals } from "./arrivals.js";
import type { AskedAgents } from "./askedAgent.js";
import type { HandOver } from "./handOver.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { Operations } from "./operations.js";
import type { Projection } from "./projection.js";
import { shellDocument, shellWindow } from "./shellWindow.js";

export interface PageIntentsPorts {
	readonly keyboard: Pick<KeyboardPlace, "inSidebar">;
	readonly operations: () => Pick<Operations, "dispatch" | "onceRegistered">;
	readonly projection: () => Pick<Projection, "outcomeOf">;
	readonly handOver: Pick<HandOver, "agent">;
	readonly arrivals: Pick<Arrivals, "chosen">;
	/** The open Agent a session asked for is on already, gone to. */
	readonly held: AskedAgents["held"];
}

export class PageIntents {
	readonly #ports: PageIntentsPorts;

	constructor(ports: PageIntentsPorts) {
		this.#ports = ports;
	}

	/** What a page asked for, carried out. */
	async dispatch(intent: PageIntent): Promise<AppOutcomeWire> {
		const { handOver, arrivals } = this.#ports;
		const held =
			intent.type === "create_agent" && intent.resume !== undefined
				? this.#ports.held(intent.resume)
				: undefined;
		const settled =
			held !== undefined
				? await held.started
				: intent.type === "set_agent_managed"
					? await handOver.agent(intent.agentId)
					: await this.#ports.operations().dispatch(intent);
		if (intent.type === "select_context" || held !== undefined)
			arrivals.chosen();
		return this.#ports.projection().outcomeOf(settled);
	}

	/** Answers the window's intents, and a phone's (`phone`). */
	answer(
		ipc: Pick<PageIpc, "handle" | "on">,
		phone: Pick<PageIpc, "handle" | "on">,
	): void {
		answerCalls(
			ipc,
			INTENT_CALLS,
			{
				// What the document dispatches while a modal has its keyboard is
				// the modal's.
				dispatch: (intent) =>
					this.#asked(intent, shellWindow().modals.isAsking()),
			},
			shellDocument,
		);
		answerCalls(phone, PHONE_INTENT_CALLS, {
			dispatch: (intent) => this.#asked(intent, false),
		});
	}

	/** `answer`: it is the answer to a question the window has up. */
	async #asked(intent: PageIntent, answer: boolean): Promise<AppOutcomeWire> {
		// An answer to a question — Go to's row, above all — is a move the
		// person made from the keyboard, and it lands where a chord's does:
		// in what it chose, not back in the Sidebar the question was asked
		// from. The sheet going away is what places the keyboard.
		if (answer) this.#ports.keyboard.inSidebar = false;
		return this.#ports.operations().onceRegistered(() => this.dispatch(intent));
	}
}
