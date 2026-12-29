/**
 * What is known of each link to another app the person is asked about
 * (`PageQuestions.askExternal`): the one place that decides whether asking
 * for a URL is a new question.
 *
 * The app opens only from the answer, so the question and the act are one
 * path. What this keeps is why a question would be about something already
 * settled:
 *
 * - **Waiting**: the URL is being asked now, in some Workspace's pane. Asked
 *   again from anywhere — a second click, the page as well as the link, the
 *   same link routed to another Workspace — it is that question, shown
 *   where it waits, never a second one left asking after the first's yes.
 *   A tab's page has one question at a time: while one of its links waits,
 *   every other it tries by itself (a launcher page retrying on a timer,
 *   each time with a new link; a kept Slack tab as it loads) is that
 *   question too, not one more after it.
 * - **Answered**: the person said yes or no, and has done nothing in a page
 *   since. A page asking again by itself (a launcher page retrying on a
 *   timer or by another road, with the same link or another) is asking
 *   about what is already open, or already declined: not asked, and not
 *   opened. Anything the person does in a page ends this, so their next
 *   click is asked as the first was; so is a link they click in DevHub, at
 *   once.
 */

import type { BrowserTabRef } from "../../ipc/browser.js";
import type { WorkspaceId } from "../../model/ids.js";

/** Who is asking: the person's click in DevHub, or a page by navigating. */
export type OutsideAsker = "person" | "page";

export type OutsideVerdict =
	/** A new question, to raise in the Workspace asked for. */
	| { readonly kind: "ask" }
	/** The question already waiting, in the Workspace it is asked in. */
	| { readonly kind: "waiting"; readonly workspaceId: WorkspaceId }
	/** Answered, and the page asks by itself: nothing to ask. */
	| { readonly kind: "answered"; readonly opened: boolean };

/** What a question is known by: its link, and the tab whose page asked. */
export interface OutsideSubject {
	readonly url: string;
	/** The tab whose page asked (`by` the page). */
	readonly from?: BrowserTabRef;
}

function keysOf(subject: OutsideSubject): string[] {
	const { url, from } = subject;
	return from === undefined
		? [`url ${url}`]
		: [`url ${url}`, `tab ${from.workspaceId} ${String(from.tab)}`];
}

export class OutsideQuestions {
	private readonly waiting = new Map<string, WorkspaceId>();
	private readonly answers = new Map<string, boolean>();

	/** What asking about `subject` in `workspaceId` is; an `ask` is waiting from now. */
	ask(
		subject: OutsideSubject,
		workspaceId: WorkspaceId,
		by: OutsideAsker,
	): OutsideVerdict {
		const keys = keysOf(subject);
		for (const key of keys) {
			const where = this.waiting.get(key);
			if (where !== undefined) return { kind: "waiting", workspaceId: where };
		}
		if (by === "page")
			for (const key of keys) {
				const opened = this.answers.get(key);
				if (opened !== undefined) return { kind: "answered", opened };
			}
		for (const key of keys) {
			this.answers.delete(key);
			this.waiting.set(key, workspaceId);
		}
		return { kind: "ask" };
	}

	/** The person answered the question about `subject`. */
	answer(subject: OutsideSubject, allow: boolean): void {
		for (const key of keysOf(subject)) {
			this.waiting.delete(key);
			this.answers.set(key, allow);
		}
	}

	/** The question about `subject` could not be shown: it was never asked. */
	withdraw(subject: OutsideSubject): void {
		for (const key of keysOf(subject)) this.waiting.delete(key);
	}

	/** The person pressed or typed in a page: what follows is theirs. */
	personActed(): void {
		this.answers.clear();
	}
}
