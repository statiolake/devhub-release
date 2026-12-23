/**
 * The board's drafts over a restart (`docs/drafts.md`): main's copy is
 * read into the page's book (`draftBook.ts`) once, before any field
 * of the board is drawn, and each field tells main what is in it from then on.
 */

import { failureStack } from "../../model/failure";
import { Listeners } from "../../model/listeners";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  draftKey,
  isBoardDraft,
  keyedDraft,
  type BoardDraftFor,
} from "../../model/draft";
import { picturesNow, draftPicturePlace } from "../draftPictures";
import { draftHere, picturesAttached, wordsWritten } from "../draftBook";
import { draftPlaceOf, useDraftReport } from "../draftReport";
import { shellBridge } from "../window/bridge";
import { useAgentsPart } from "./AgentsContext";
import { memory, takeBoardDrafts } from "./orchestratorMemory";

const listeners = new Listeners<() => void>();
const subscribe = (listener: () => void) => {
  return listeners.add(listener);
};
let asked = false;
let hearing = false;

/**
 * From then on the book has what is gone on with on a phone, for as long as
 * the page is there: a field drawn later is drawn with it.
 */
function hear(): void {
  if (hearing) return;
  hearing = true;
  shellBridge().onDraftElsewhere(({ of, words }) => {
    if (isBoardDraft(of) && memory.told) wordsWritten(draftKey(of), words);
  });
  shellBridge().onDraftPictures(({ of, ids }) => {
    if (!isBoardDraft(of) || !memory.told) return;
    const its = () => draftHere(of).pictures;
    void picturesNow(its(), ids, draftPicturePlace(of).get).then(
      (now) => {
        picturesAttached(of, now(its()));
      },
      (error: unknown) => {
        // A field of it says so itself (`useDraftPictures`).
        console.warn(
          "[devhub] a draft's pictures were not read",
          failureStack(error),
        );
      },
    );
  });
}

/** Whether what main kept is in the page's book: a field is drawn from then on. */
export function useBoardDrafts(): boolean {
  const reportFailure = useAgentsPart("reportFailure");
  const here = useSyncExternalStore(subscribe, () => memory.told);
  useEffect(() => {
    hear();
    if (here || asked) return;
    asked = true;
    shellBridge()
      .getBoardDrafts()
      .then(takeBoardDrafts, (error: unknown) => {
        // The fields are the person's all the same, empty.
        takeBoardDrafts([]);
        reportFailure(error);
      })
      .finally(() => {
        asked = false;
        listeners.tell();
      });
  }, [here, reportFailure]);
  return here;
}

/**
 * The field of the draft holds `words`: told to main (`useDraftReport`). The
 * words it is first drawn with are the book's, which main has. `take`: it
 * holds these now (`Elsewhere`).
 */
export function useBoardDraft(
  of: BoardDraftFor,
  words: string,
  take: (words: string) => void,
): ReturnType<typeof useDraftReport> {
  const reportFailure = useAgentsPart("reportFailure");
  const [known] = useState(words);
  const key = draftKey(of);
  // The same place for as long as it is the same draft, however it is put.
  const place = useMemo(() => draftPlaceOf(keyedDraft(key)!), [key]);
  return useDraftReport(key, words, known, place.save, reportFailure, {
    heard: place.heard,
    take: (text) => {
      take(text);
      return true;
    },
  });
}
