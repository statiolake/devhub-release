import { closedUndone, type NamedItem } from "../../model/github";
import type { GlyphName } from "./sidebar/icons";

/**
 * Which mark an item wears, by what became of it.
 *
 * Each GitHub's own drawing — there is no state here that has to be told from
 * another by colour, which is what lets the whole column go grey at rest. See
 * `icons.tsx`. An Issue closed with its work not done wears GitHub's slash;
 * one not read, the mark of its kind.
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

/** An item's mark in a link. */
export interface ItemLinkMark {
  readonly glyph: GlyphName;
  /** Its state is known: one not read is quiet there. */
  readonly read: boolean;
}

export function itemLinkMark(item: NamedItem): ItemLinkMark {
  return { glyph: itemGlyph(item), read: item.state !== undefined };
}
