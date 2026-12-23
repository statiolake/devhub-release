/**
 * The conversation engine and main's client of it, back to back in the
 * test's own process: every message a copy that arrives a turn later, as it
 * would crossing processes, and an engine that dies when the test says.
 */

import type { Clock } from "../../model/clock.js";
import type { HostRuntime } from "../agent/conversation/hostLink.js";
import type { EngineProcess, StreamChannel } from "./client.js";
import { ConversationEngine } from "./engine.js";
import type { EnginePort } from "./enginePages.js";
import type { FromEngine, ToEngine } from "./protocol.js";

/** A port pair whose messages and close arrive a turn later, in order, cloned. */
export function fakeChannel(): StreamChannel {
	let listener: ((event: { data: unknown }) => void) | undefined;
	let closed: (() => void) | undefined;
	const port2 = {
		on: (event: string, given: unknown) => {
			if (event === "message")
				listener = given as (event: { data: unknown }) => void;
			if (event === "close") closed = given as () => void;
			return port2;
		},
		start: () => undefined,
		close: () => undefined,
	};
	const port1 = {
		postMessage: (message: Uint8Array | null) => {
			const copy = structuredClone(message);
			setImmediate(() => listener?.({ data: copy }));
		},
		close: () => {
			setImmediate(() => closed?.());
		},
	};
	return { port1, port2 };
}

/** Engines started by the client, each its own `ConversationEngine` behind a cloning wire. */
export function launcher(
	clock?: Clock,
	localRuntime: () => HostRuntime = () => {
		throw new Error("no Agent on this machine in this test");
	},
) {
	const engines: { die: (code: number) => void; seen: ToEngine[] }[] = [];
	const launch = (): EngineProcess => {
		let toMain: ((message: FromEngine) => void) | undefined;
		let exit: ((code: number) => void) | undefined;
		let alive = true;
		const seen: ToEngine[] = [];
		const engine = new ConversationEngine({
			post: (message) => {
				const copy = structuredClone(message);
				setImmediate(() => {
					if (alive) toMain?.(copy);
				});
			},
			...(clock === undefined ? {} : { clock }),
			localRuntime,
		});
		engines.push({
			seen,
			die: (code) => {
				alive = false;
				exit?.(code);
			},
		});
		return {
			postMessage: (message, transfer) => {
				const copy = structuredClone(message);
				seen.push(copy);
				setImmediate(() => {
					if (alive) engine.receive(copy, (transfer ?? []) as EnginePort[]);
				});
			},
			onMessage: (listener) => {
				toMain = listener;
			},
			onExit: (listener) => {
				exit = listener;
			},
			kill: () => {
				alive = false;
			},
		};
	};
	return { engines, launch };
}
