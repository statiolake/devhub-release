/**
 * The conversation engine in main's own process: what runs the conversations
 * once the utility process was given up on (`client.ts`). It is the same
 * `ConversationEngine`, spoken to in the same messages, each one a copy that
 * arrives in a later turn of the loop as it would from another process, so
 * nothing about a conversation differs but whose time it takes.
 */

import type { Runtime } from "../runtime/runtime.js";
import type { EngineLauncher } from "./client.js";
import { ConversationEngine } from "./engine.js";
import type { EnginePort } from "./enginePages.js";
import type { FromEngine } from "./protocol.js";

export function engineInMain(localRuntime: () => Runtime): EngineLauncher {
	return () => {
		let hear: (message: FromEngine) => void = () => undefined;
		let over = false;
		const later = (say: () => void) => {
			setImmediate(() => {
				if (!over) say();
			});
		};
		const engine = new ConversationEngine({
			post: (message) => {
				const copy = structuredClone(message);
				later(() => hear(copy));
			},
			localRuntime,
		});
		return {
			postMessage: (message, ports = []) => {
				const copy = structuredClone(message);
				later(() => engine.receive(copy, ports as readonly EnginePort[]));
			},
			onMessage: (listener) => {
				hear = listener;
			},
			// It ends with DevHub.
			onExit: () => undefined,
			kill: () => {
				over = true;
			},
		};
	};
}
