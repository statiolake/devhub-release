/**
 * A call from a phone, run or refused (`docs/web-ui.md`, "What a phone may
 * do").
 *
 * The handler that answers the window's pages reads nothing of who asked, or it
 * does not compile.
 */

import type { WebSessionId } from "../../model/ids.js";
import { PHONE_CALLS } from "../../ipc/phone.js";
import { NOT_A_PHONE_COMMAND } from "../../model/phoneCommands.js";
import { Refusal } from "../../model/refusal.js";
import type { PhoneStream } from "./phoneStream.js";

/** Never run, said to the page with this status. */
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

export const notFound = (): CallRefused => askedAmiss(404, "Not found.");

/** What answers a channel (`phoneParts.ts`). */
export type PhoneHandler = (
	channel: string,
) => (event: never, ...args: unknown[]) => unknown;

/** `stream`: the page's, which a call that is the stream's own has to name. */
export async function runWebCall(
	handler: PhoneHandler,
	channel: string,
	args: readonly unknown[],
	sessionId: WebSessionId,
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
					? sessionId
					: null,
		senderFrame: null,
	};
	// The phone's wire is JSON, where what was left out is `null`: no member
	// is given one (`webWire.ts`).
	const given = args.map((one) => one ?? undefined);
	return await handler(channel)(event as never, ...given);
}
