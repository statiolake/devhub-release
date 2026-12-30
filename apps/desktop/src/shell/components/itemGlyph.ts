import { closedUndone, isItemRead, type NamedItem } from "../../model/github";
import type { GlyphName } from "./sidebar/icons";

/**
 * Each mark is GitHub's own drawing, and no state has to be told from another
 * by colour, which lets the whole column go grey at rest. An item not read
 * wears the mark of its kind.
 */
export function itemGlyph(item: NamedItem): GlyphName {
  if (item.kind === "issue")
    return item.state !== "closed"
      ? "issueOpen"
      : closedUndone(item)
        ? "issueNotPlanned"
        : "issueClosed";
  switch (item.state) {
    case undefined:
    case "open":
      return "pullRequest";
    case "draft":
      return "pullRequestDraft";
    case "closed":
      return "pullRequestClosed";
    case "merged":
      return "pullRequestMerged";
  }
}

export interface ItemLinkMark {
  readonly glyph: GlyphName;
  /** Its state is known: one not read is quiet there. */
  readonly read: boolean;
}

export function itemLinkMark(item: NamedItem): ItemLinkMark {
  return { glyph: itemGlyph(item), read: isItemRead(item) };
}
