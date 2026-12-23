/**
 * Ports for the tests of a stream's `source` and `link`: Node's own
 * `MessageChannel`, shaped as Electron's `MessagePortMain` is.
 *
 * Node's port hands a listener the message itself where Electron's hands it
 * `{ data }`; that is the only difference the streams see. A test closes
 * every port it made, or vitest waits on them.
 */

import { MessageChannel, type MessagePort } from "node:worker_threads";

import type { LinkPort } from "../terminal/streamRun.js";

/** Node's `port` as Electron's shape: a stream's source, or a link port. */
export function electronShaped(port: MessagePort): LinkPort {
	return {
		postMessage: (message) => port.postMessage(message),
		on(event: "message" | "close", listener: (event: never) => void) {
			if (event === "message") {
				port.on("message", (data: unknown) =>
					(listener as (event: { data: unknown }) => void)({ data }),
				);
			} else {
				port.on("close", listener as () => void);
			}
			return this;
		},
		start: () => port.start(),
		close: () => port.close(),
	};
}

/**
 * A channel whose `near` end the test holds and whose `far` end, shaped as
 * Electron's, is handed to the stream.
 */
export function testChannel(): { near: MessagePort; far: LinkPort } {
	const { port1, port2 } = new MessageChannel();
	return { near: port1, far: electronShaped(port2) };
}

/** The next message on `port`, or a rejection if it closes first. */
export function nextMessage(port: MessagePort): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const onMessage = (data: unknown) => {
			port.off("close", onClose);
			resolve(data);
		};
		const onClose = () => {
			port.off("message", onMessage);
			reject(new Error("the port closed before a message came"));
		};
		port.once("message", onMessage);
		port.once("close", onClose);
	});
}

/** Resolves once `port` is closed, from either end. */
export function closed(port: MessagePort): Promise<void> {
	return new Promise((resolve) => port.once("close", () => resolve()));
}
