/**
 * What a page asks of the drafts main keeps (`DRAFT_CALLS`,
 * `drafts/drafts.ts`), and what every page is told of them.
 */

import { DRAFT_CALLS } from "../../ipc/drafts.js";
import type { DraftFor } from "../../model/draft.js";
import { failureText } from "../../model/failure.js";
import type { Drafts } from "../drafts/drafts.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import type { Notices } from "./notices.js";
import type { Pushes } from "./pushes.js";

export interface DraftCallsParts {
	readonly drafts: Drafts;
	readonly pushes: Pick<Pushes, "tell">;
	readonly notices: Pick<Notices, "report">;
}

export function answerDraftCalls(
	ipc: Pick<PageIpc, "handle" | "on">,
	parts: DraftCallsParts,
): void {
	const { drafts, pushes, notices } = parts;
	const tellPictures = (of: DraftFor) => {
		pushes.tell(DRAFT_CALLS.onDraftPictures, {
			of,
			ids: drafts.pictureIds(of),
		});
	};
	answerCalls(ipc, DRAFT_CALLS, {
		getDraft: (of) => drafts.forPage(of),
		getBoardDrafts: () => drafts.board(),
		getDraftPictures: (of) => drafts.picturesForPage(of),
		addDraftPicture: (of, picture, phone) => {
			const why = drafts.addPicture(of, picture);
			if (phone === true && why === undefined) tellPictures(of);
			return why ?? null;
		},
		dropDraftPicture: (of, id, phone) => {
			drafts.dropPicture(of, id);
			if (phone === true) tellPictures(of);
		},
		beginDraft: async (of, field, words, phone) => {
			const had = await drafts.begin(of, field, words);
			if (phone === true)
				pushes.tell(DRAFT_CALLS.onDraftElsewhere, {
					of,
					words: drafts.get(of),
				});
			return had;
		},
		saveDraft: (of, words, from) => {
			const had = drafts.get(of);
			const taken = drafts.set(of, words, from);
			// Only a phone says what its words went on from. The same words said
			// again are nothing new to a field that may have moved on.
			if (taken && from !== undefined && words !== had)
				pushes.tell(DRAFT_CALLS.onDraftElsewhere, { of, words });
			return taken;
		},
	});
	drafts.onPicturesWent(tellPictures);
	drafts.onPictureLost((label, error) => {
		notices.report({
			summary: `下書きに付けた画像「${label}」を読み取れなかったため、外しました。文は残っています。`,
			technical: failureText(error),
		});
	});
}
