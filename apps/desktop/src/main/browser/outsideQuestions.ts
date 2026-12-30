/**
 * What is known of each link to another app the person is asked about
 * (`PageQuestions.askExternal`): which is being asked now, and which was answered
 * with nothing done in a page since. When asking for a URL is a new question, and
 * when it is one of these: `docs/browser.md`, "The profile", "Other schemes".
 */

import type { BrowserTabRef } from "../../ipc/browser.js";
import type { WorkspaceId } from "../../model/ids.js";

/** `person`: by a click in DevHub; `page`: by navigating. */
export type OutsideAsker = "person" | "page";

export type OutsideVerdict =
	/** To raise in the Workspace asked for. */
	| { readonly kind: "ask" }
	/** In the Workspace it is asked in. */
	| { readonly kind: "waiting"; readonly workspaceId: WorkspaceId }
	/** The page asks by itself: nothing to ask. */
	| { readonly kind: "answered"; readonly opened: boolean };

export interface OutsideSubject {
	readonly url: string;
	/** For one a page asked. */
	readonly from?: BrowserTabRef;
}

function keysOf(subject: OutsideSubject): string[] {
	const { url, from } = subject;
	return from === undefined
		? [`url ${url}`]
		: [`url ${url}`, `tab ${from.pageId}`];
}

export class OutsideQuestions {
	private readonly waiting = new Map<string, WorkspaceId>();
	private readonly answers = new Map<string, boolean>();

	/** An `ask` is waiting from now. */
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

	answer(subject: OutsideSubject, allow: boolean): void {
		for (const key of keysOf(subject)) {
			this.waiting.delete(key);
			this.answers.set(key, allow);
		}
	}

	/** It could not be shown, so it was never asked. */
	withdraw(subject: OutsideSubject): void {
		for (const key of keysOf(subject)) this.waiting.delete(key);
	}

	/** They pressed or typed in a page: what follows is theirs. */
	personActed(): void {
		this.answers.clear();
	}
}
