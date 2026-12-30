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
	/** Empty: nothing. */
	getDraft: call<(of: DraftFor) => string>({
		heard: takes(of),
		phone: "reads",
	}),
	getBoardDrafts: call<() => readonly BoardDraft[]>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * Main keeps the last it is told, across restarts, for as long as what it is
	 * for is there. `from`: the draft the words began from (`Drafts.set`); the
	 * answer is false when the draft is another one by now.
	 */
	saveDraft: call<(of: DraftFor, words: string, from?: string) => boolean>({
		heard: takes(of, ["words", text], ["from", optional(text)]),
		phone: "acts",
	}),
	/**
	 * `words` were typed into `field` before main said its draft (`Drafts.begin`).
	 * Said again as they change; answers what they come after, for the field to
	 * put ahead of them.
	 */
	beginDraft: call<
		(of: DraftFor, field: string, words: string, phone?: boolean) => string
	>({
		heard: takes(of, ["field", text], ["words", text], phone),
		phone: "acts",
	}),
	/** In the order they were attached. */
	getDraftPictures: call<(of: DraftFor) => readonly DraftPicture[]>({
		heard: takes(of),
		phone: "reads",
	}),
	/**
	 * Said of each alone, so what one page attached is never taken away by another
	 * that did not know of it. Answers why it is not kept beyond the page; null
	 * (as a phone is told nothing else): it is.
	 */
	addDraftPicture: call<
		(of: DraftFor, picture: DraftPicture, phone?: boolean) => string | null
	>({
		heard: takes(of, ["picture", picture], phone),
		phone: "acts",
	}),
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
	 * For a field of the window's that still shows what the phone's words went on
	 * from. A phone hears it of the window's as its own is refused (`from`).
	 */
	onDraftElsewhere: push<{ readonly of: DraftFor; readonly words: string }>(),
});
