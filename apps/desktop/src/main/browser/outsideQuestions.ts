/**
 * What is known of each link to another app the person is asked about
 * (`BrowserHost.askExternal`): the one place that decides whether asking
 * for a URL is a new question.
 *
 * The app opens only from the answer, so the question and the act are one
 * path. What this keeps is why a question would be about something already
 * settled (#201, #229):
 *
 * - **Waiting**: the URL is being asked now, in some Workspace's pane. Asked
 *   again from anywhere — a second click, the page as well as the link, the
 *   same link routed to another Workspace — it is that question, shown
 *   where it waits, never a second one left asking after the first's yes.
 * - **Answered**: the person said yes or no, and has done nothing in a page
 *   since. A page asking again by itself (a launcher page retrying on a
 *   timer or by another road) is asking about what is already open, or
 *   already declined: not asked, and not opened. Anything the person does in
 *   a page ends this, so their next click is asked as the first was; so is a
 *   link they click in DevHub, at once.
 */

/** Who is asking: the person's click in DevHub, or a page by navigating. */
export type OutsideAsker = "person" | "page";

export type OutsideVerdict =
	/** A new question, to raise in the Workspace asked for. */
	| { readonly kind: "ask" }
	/** The question already waiting, in the Workspace it is asked in. */
	| { readonly kind: "waiting"; readonly workspaceId: string }
	/** Answered, and the page asks by itself: nothing to ask. */
	| { readonly kind: "answered"; readonly opened: boolean };

export class OutsideQuestions {
	private readonly waiting = new Map<string, string>();
	private readonly answers = new Map<string, boolean>();

	/** What asking for `url` in `workspaceId` is; an `ask` is waiting from now. */
	ask(url: string, workspaceId: string, by: OutsideAsker): OutsideVerdict {
		const where = this.waiting.get(url);
		if (where !== undefined) return { kind: "waiting", workspaceId: where };
		const opened = this.answers.get(url);
		if (by === "page" && opened !== undefined)
			return { kind: "answered", opened };
		this.answers.delete(url);
		this.waiting.set(url, workspaceId);
		return { kind: "ask" };
	}

	/** The person answered the question for `url`. */
	answer(url: string, allow: boolean): void {
		this.waiting.delete(url);
		this.answers.set(url, allow);
	}

	/** The question for `url` could not be shown: it was never asked. */
	withdraw(url: string): void {
		this.waiting.delete(url);
	}

	/** The person pressed or typed in a page: what follows is theirs. */
	personActed(): void {
		this.answers.clear();
	}
}
