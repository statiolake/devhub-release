/**
 * What is written in one field of a conversation, other than its composer, and
 * not sent (`docs/drafts.md`).
 */

import { useMemo } from "react";
import type { DraftPart } from "../../model/draft";
import { useKeptDraft } from "../draftReport";
import { useSameShape } from "../useSameShape";
import { useConversationActions } from "./ConversationContext";

export function usePartDraft(
  part: DraftPart,
  words: string,
  bring: (kept: string, instead: boolean) => void,
): ReturnType<typeof useKeptDraft> {
  const { draft, reportFailure } = useConversationActions();
  const same = useSameShape(part);
  const place = useMemo(() => draft(same), [same, draft]);
  return useKeptDraft(place, words, bring, reportFailure);
}
