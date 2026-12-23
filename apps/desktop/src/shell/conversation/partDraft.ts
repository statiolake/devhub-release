/**
 * What is written in one field of a conversation, other than its composer, and
 * not sent: read from main as the field is drawn, and told to it from then on
 * (`docs/drafts.md`).
 */

import { useMemo } from "react";
import type { DraftPart } from "../../model/draft";
import { useKeptDraft } from "../draftReport";
import { useConversationActions } from "./ConversationContext";

/** `useKeptDraft` for `part` of the conversation this is drawn in. */
export function usePartDraft(
  part: DraftPart,
  words: string,
  bring: (kept: string, instead: boolean) => void,
): ReturnType<typeof useKeptDraft> {
  const {
    draftKey,
    saveDraft,
    beginDraft,
    keptDraft,
    onDraftElsewhere,
    reportFailure,
  } = useConversationActions();
  const key = JSON.stringify(part);
  const place = useMemo(() => {
    const its = JSON.parse(key) as DraftPart;
    return {
      key: draftKey(its),
      get: () => keptDraft(its),
      begin: (field: string, text: string) => beginDraft(field, text, its),
      save: (text: string) => saveDraft(text, its),
      heard: (listener: (words: string) => void) =>
        onDraftElsewhere(listener, its),
    };
  }, [key, draftKey, keptDraft, beginDraft, saveDraft, onDraftElsewhere]);
  return useKeptDraft(place, words, bring, reportFailure);
}
