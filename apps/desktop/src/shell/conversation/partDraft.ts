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
  const { draft, reportFailure } = useConversationActions();
  const key = JSON.stringify(part);
  const place = useMemo(
    () => draft(JSON.parse(key) as DraftPart),
    [key, draft],
  );
  return useKeptDraft(place, words, bring, reportFailure);
}
