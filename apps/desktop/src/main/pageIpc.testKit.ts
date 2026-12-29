/** Who answers a page's IPC (`pageIpc.ts`), kept by channel, for a test that asks as a page does. */

import { fakeOf } from "../model/fake.testKit.js";
import type { PageIpc } from "./pageIpc.js";

type Answer = (event: unknown, ...given: unknown[]) => unknown;

interface Asked {
	readonly channel: string;
}

function answerOf(
	kept: ReadonlyMap<string, Answer>,
	{ channel }: Asked,
): Answer {
	const answer = kept.get(channel);
	if (answer === undefined) throw new Error(`nobody answers ${channel}`);
	return answer;
}

/** An `ipcMain`, guarded or not, that registers and is asked by hand. */
export function heardIpc() {
	const handlers = new Map<string, Answer>();
	const listeners = new Map<string, Answer>();
	return {
		ipc: fakeOf<PageIpc>("PageIpc", {
			handle: (channel: string, answer: Answer) => {
				handlers.set(channel, answer);
			},
			on: (channel: string, answer: Answer) => {
				listeners.set(channel, answer);
			},
		}),
		/** The channels asked with `ask`, in the order they were registered. */
		answered: (): readonly string[] => [...handlers.keys()],
		/** `sender` asks; what is thrown at once is refused all the same, as it is over IPC. */
		ask: async (
			sender: unknown,
			call: Asked,
			...given: readonly unknown[]
		): Promise<unknown> => answerOf(handlers, call)(asking(sender), ...given),
		/** `sender` says it, or begins to listen; what is thrown is the caller's. */
		tell: (
			sender: unknown,
			call: Asked,
			...given: readonly unknown[]
		): unknown => answerOf(listeners, call)(asking(sender), ...given),
	};
}

/** The event of a message from `sender`'s main frame. */
const asking = (sender: unknown) => ({
	sender,
	senderFrame: (sender as { mainFrame?: unknown } | null | undefined)
		?.mainFrame,
});
