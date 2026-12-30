/** The pictures of a message being written on the board. */

import { useSame } from "../useSame";
import type { SentImage } from "../../model/conversation";
import type { PictureUpload } from "../../ipc/orchestrator";
import { useCallback, useMemo, useState } from "react";
import {
  draftKey,
  type BoardDraftFor,
  type DraftPicture,
} from "../../model/draft";
import {
  draftPicturePlace,
  picturesOver,
  useDraftPictures,
} from "../draftPictures";
import { useAgentsPart } from "./AgentsContext";
import { draftHere, picturesAttached } from "../draftBook";
import { readImages } from "../conversation/attachedImages";
import { pictureNamesBeside } from "../../model/escalationVisuals";
import { failureWords } from "../failure";
import { fromBase64 } from "../../model/base64";

export function uploadOf(image: SentImage): PictureUpload {
  return { name: image.label, bytes: fromBase64(image.source.base64) };
}

/**
 * Kept in the page's book (`draftBook.ts`; closing the popover loses none) and
 * by main (`useDraftPictures`).
 */
export function usePictures(of: BoardDraftFor) {
  const its = useSame(of, draftKey);
  const place = useMemo(() => draftPicturePlace(its), [its]);
  const inBook = useCallback(() => draftHere(its).pictures, [its]);
  const remember = useCallback(
    (pictures: readonly DraftPicture[]) => picturesAttached(its, pictures),
    [its],
  );
  // Why the last pictures offered were not attached: shown, never dropped.
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const failed = useAgentsPart("reportFailure");
  const { pictures, images, notKept, change, add, remove } = useDraftPictures(
    place,
    inBook,
    failed,
    remember,
  );
  /**
   * Each under a name no other of this message's has (pasted ones are all
   * `image.png`). `placed` is told the names: the words place each by it
   * (`withPictureReferences`).
   */
  const attach = useCallback(
    (files: readonly File[], placed: (names: readonly string[]) => void) => {
      if (files.length === 0) return;
      setProblem(undefined);
      void readImages(files).then(
        (read) => {
          const nameFor = pictureNamesBeside(
            inBook().map((one) => one.image.label),
          );
          const named = read.map((image) => {
            const label = nameFor(image.label);
            return label === image.label ? image : { ...image, label };
          });
          add(named);
          placed(named.map((image) => image.label));
        },
        (error: unknown) => {
          setProblem(failureWords(error));
        },
      );
    },
    [inBook, add],
  );
  /**
   * On their way: still drawn, no longer unsent. The words go from the book
   * at the same click.
   */
  const going = useCallback(() => {
    remember([]);
  }, [remember]);
  const bookWithout = useCallback(
    (these: readonly DraftPicture[]) =>
      inBook().filter((one) => !these.includes(one)),
    [inBook],
  );
  /** They did not go: unsent again, before any attached since. */
  const back = useCallback(
    (kept: readonly DraftPicture[]) => {
      remember([...kept, ...bookWithout(kept)]);
    },
    [remember, bookWithout],
  );
  /**
   * Only what was sent goes: anything attached since stays. By the book: the
   * field may be gone by the time it went.
   */
  const sent = useCallback(
    (gone: readonly DraftPicture[]) => {
      const left = bookWithout(gone);
      change(() => left);
      picturesOver(gone);
      for (const { id } of gone) void place.drop(id).catch(failed);
    },
    [bookWithout, change, place, failed],
  );
  return {
    pictures,
    images,
    notKept,
    attach,
    remove,
    going,
    back,
    sent,
    problem,
  };
}
