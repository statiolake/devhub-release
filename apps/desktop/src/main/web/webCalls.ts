/**
 * A call from a phone (`docs/web-ui.md`, "What a phone may do"), run or
 * refused. What a phone may ask is what its declaration says (`PHONE_CALLS`,
 * `ipc/phone.ts`): a call that is not there is refused before anything runs.
 * One that is has the handler that answers the window's pages, which reads
 * nothing of who asked, or it does not compile; or, where only a phone asks
 * it, the phone's own (`phoneParts.ts`), which is told the page's stream when
 * the call is the stream's, and the sign-in when it is the phone's.
 */

import type { WebSessionId } from "./webSessions.js";
import { PHONE_CALLS } from "../../ipc/phone.js";
import { NOT_A_PHONE_COMMAND } from "../../model/phoneCommands.js";
import { Refusal } from "../../model/refusal.js";
import type { PhoneStream } from "./phoneStream.js";

/** A call refused: never run, said to the page with this status. */
export class CallRefused extends Refusal {
	constructor(
		readonly status: number,
		message: string,
		shown?: string,
	) {
		super(message, shown);
	}
}

/** The refusal of what DevHub's page never asks: what asked is something else, or DevHub is at fault. */
export function askedAmiss(status: number, message: string): CallRefused {
	return new CallRefused(
		status,
		message,
		"DevHub に読み取れない形で届いたので、何も行っていません。ページを再読み込みしても同じなら、DevHub の不具合です。",
	);
}

/** The refusal of an address DevHub has nothing at. */
export const notFound = (): CallRefused => askedAmiss(404, "Not found.");

/** What answers a channel (`pageIpcHandler`). */
export type PhoneHandler = (
	channel: string,
) => (event: never, ...args: unknown[]) => unknown;

/** Run one call from the phone of `session`, or refuse it. `stream`: the page's, which a call that is the stream's own has to name. */
export async function runWebCall(
	handler: PhoneHandler,
	channel: string,
	args: readonly unknown[],
	session: WebSessionId,
	stream: () => PhoneStream,
): Promise<unknown> {
	const asked = PHONE_CALLS.get(channel);
	if (asked === undefined)
		throw new CallRefused(
			403,
			`${channel} is not available on the phone.`,
			NOT_A_PHONE_COMMAND,
		);
	// What a phone's request stands for to a handler: no page of the window.
	const event = {
		sender:
			asked.asker === "stream"
				? stream()
				: asked.asker === "phone"
					? session
					: null,
		senderFrame: null,
	};
	// The phone's wire is JSON, where what was left out is `null`: no member
	// is given one (`webWire.ts`).
	const given = args.map((one) => one ?? undefined);
	return await handler(channel)(event as never, ...given);
}
