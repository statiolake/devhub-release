/**
 * One end of a message port, as Electron's `MessagePortMain` and a test's fake
 * of it both are: of it, what DevHub uses. `Sent`: what is posted on it.
 */
export interface EventPort<Sent = unknown> {
	postMessage(message: Sent): void;
	on(event: "message", listener: (event: { data: unknown }) => void): unknown;
	on(event: "close", listener: () => void): unknown;
	start(): void;
	close(): void;
}

/** One that is only listened to. */
export type HeardPort = Omit<EventPort, "postMessage">;

/**
 * Electron's `process.parentPort`: how a utility process hears main and
 * answers it. `P`: what comes over with a message.
 */
export interface ParentPort<P> {
	on(
		event: "message",
		listener: (event: {
			readonly data: unknown;
			readonly ports: readonly P[];
		}) => void,
	): void;
	postMessage(message: unknown): void;
}

/** This process's; undefined: it is no Electron utility process. */
export function parentPortOf<P>(): ParentPort<P> | undefined {
	return (process as unknown as { readonly parentPort?: ParentPort<P> })
		.parentPort;
}

/** A pair of entangled ports: Electron's `MessageChannelMain` in DevHub. */
export interface PortPair {
	readonly port1: EventPort;
	readonly port2: EventPort;
}
