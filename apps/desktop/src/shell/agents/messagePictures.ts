/**
 * The pictures of a message being written on the board: kept while it is not
 * sent, and their bytes as they go.
 */

import type { SentImage } from "../../model/conversation";
import type { PictureUpload } from "../../ipc/orchestrator";
import { useCallback, useMemo, useState } from "react";
import {
  draftKey,
  keyedDraft,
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
import { uniquePictureName } from "../../model/escalationVisuals";
import { failureWords } from "../failure";

/** A picture's bytes, for the wire (`PictureUpload`). */
export function uploadOf(image: SentImage): PictureUpload {
  const binary = atob(image.source.base64);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1)
    bytes[at] = binary.charCodeAt(at);
  return { name: image.label, bytes };
}

/**
 * The pictures attached to one unsent message of the board, kept in
 * the page's book (`draftBook.ts`; closing the popover loses none) and by main
 * (`useDraftPictures`).
 */
export function usePictures(of: BoardDraftFor) {
  const key = draftKey(of);
  // The same draft for as long as it is of the same, however it is put.
  const its = useMemo(() => keyedDraft(key)!, [key]);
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
   * Pictures read and attached, each under a name no other of this
   * message's has (pasted ones are all `image.png`), and `placed` told the
   * names: the words place each by it (`withPictureReferences`).
   */
  const attach = useCallback(
    (files: readonly File[], placed: (names: readonly string[]) => void) => {
      if (files.length === 0) return;
      setProblem(undefined);
      void readImages(files).then(
        (read) => {
          const taken = new Set(inBook().map((one) => one.image.label));
          const named = read.map((image) => {
            const label = uniquePictureName(image.label, taken);
            taken.add(label);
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
  /** They did not go: unsent again, before any attached since. */
  const back = useCallback(
    (kept: readonly DraftPicture[]) => {
      remember([...kept, ...inBook().filter((one) => !kept.includes(one))]);
    },
    [remember, inBook],
  );
  /**
   * Only what was sent goes: anything attached since stays. By the book: the
   * field may be gone by the time it went.
   */
  const sent = useCallback(
    (gone: readonly DraftPicture[]) => {
      const left = inBook().filter((one) => !gone.includes(one));
      change(() => left);
      picturesOver(gone);
      for (const { id } of gone) void place.drop(id).catch(failed);
    },
    [inBook, change, place, failed],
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
