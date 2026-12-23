/**
 * The person's unsent words, between any field and main, which keeps them
 * (`docs/drafts.md`). No verb of `devhub --tell` reaches these: what is not
 * sent is nobody's to read.
 */

import {
	draftFor,
	type BoardDraft,
	type DraftFor,
	type DraftPicture,
} from "../model/draft.js";
import { call, family, nothing, push } from "./calls.js";
import { images } from "./conversation.js";
import { flag, optional, readBy, recordOf, takes, text } from "./takes.js";

const of = ["of", readBy(draftFor, "what a draft is for")] as const;

const picture = recordOf<DraftPicture>({
	id: text,
	image: (given, what) => images([given], what)[0]!,
});

/** Said by a phone's page alone: the window is told then. */
const phone = ["phone", optional(flag)] as const;

export const DRAFT_CALLS = family("drafts", {
	/** What main has for it; empty: nothing. */
	getDraft: call<(of: DraftFor) => string>({
		heard: takes(of),
		phone: "reads",
	}),
	/** Every draft of the Orchestrator's board. */
	getBoardDrafts: call<() => readonly BoardDraft[]>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * It is now `words` (empty: none). Main keeps the last it is told, across
	 * restarts, for as long as what it is for is there.
	 *
	 * `from` is the draft the words began from, said by a page that may have
	 * been out of touch: false, and the draft is another one by now, which
	 * stands (`Drafts.set`).
	 */
	saveDraft: call<(of: DraftFor, words: string, from?: string) => boolean>({
		heard: takes(of, ["words", text], ["from", optional(text)]),
		phone: "acts",
	}),
	/**
	 * `words` were typed into `field` (a name the page gives it, once) before
	 * main said its draft: kept after what main has, never in its place. Said
	 * again as they change; answers what they come after, for the field to put
	 * ahead of them.
	 */
	beginDraft: call<
		(of: DraftFor, field: string, words: string, phone?: boolean) => string
	>({
		heard: takes(of, ["field", text], ["words", text], phone),
		phone: "acts",
	}),
	/** The pictures main has for it, in the order they were attached. */
	getDraftPictures: call<(of: DraftFor) => readonly DraftPicture[]>({
		heard: takes(of),
		phone: "reads",
	}),
	/**
	 * A picture was attached to it: said of each alone, so what one page attached
	 * is never taken away by another that did not know of it. Answers why it is
	 * not kept beyond the page; null (as a phone is told nothing else): it is.
	 */
	addDraftPicture: call<
		(of: DraftFor, picture: DraftPicture, phone?: boolean) => string | null
	>({
		heard: takes(of, ["picture", picture], phone),
		phone: "acts",
	}),
	/** The picture is not attached to it any more. */
	dropDraftPicture: call<(of: DraftFor, id: string, phone?: boolean) => void>({
		heard: takes(of, ["id", text], phone),
		phone: "acts",
	}),
	/**
	 * Which pictures it has now, where a phone attached or took one away, or a
	 * message took them along: for the window, as `onDraftElsewhere`.
	 */
	onDraftPictures: push<{
		readonly of: DraftFor;
		readonly ids: readonly string[];
	}>(),
	/**
	 * It was gone on with on a phone, and is `words` now. The window is told, for
	 * a field of its that still shows what they went on from. A phone hears it
	 * of the window's as its own is refused (`from`).
	 */
	onDraftElsewhere: push<{ readonly of: DraftFor; readonly words: string }>(),
});
