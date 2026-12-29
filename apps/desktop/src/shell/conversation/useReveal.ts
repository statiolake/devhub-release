/**
 * Bringing something of the conversation into view: a request that waits, a
 * background task's call.
 */

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { EntryId, Transcript } from "../../model/conversation";
import { drawEntry } from "./chunkElements";
import { lineage } from "./entryTree";
import { markScrollIntent } from "./followScroll";
import type { SubagentLayout } from "./subagentLayout";

/**
 * Something to bring into view in the pane: the first element `selector`
 * finds, which must be drawn (`missing` says what broke if it is not),
 * `within` being the entries it may be in. `open`
 * opens what of its own it has folded and says what takes the keyboard; by
 * default the element itself.
 */
interface Reveal {
  readonly selector: string;
  readonly within: readonly EntryId[];
  readonly missing: string;
  readonly open?: (found: HTMLElement) => HTMLElement;
}

export function useReveal(
  surface: RefObject<HTMLElement | null>,
  /** The transcript as it is when something is asked for. */
  latest: RefObject<Transcript>,
  maximize: SubagentLayout["maximize"],
): (wanted: Reveal) => void {
  // Something drawn in the conversation while a subagent fills the pane is
  // shown by switching back first; it is then found once it is drawn.
  const [revealing, setRevealing] = useState<Reveal | undefined>(undefined);
  const show = useCallback(
    (wanted: Reveal) => {
      const found = surface.current?.querySelector<HTMLElement>(
        wanted.selector,
      );
      if (!found) throw new Error(wanted.missing);
      if (found.closest('[data-view="conversation"][hidden]')) {
        maximize(undefined);
        setRevealing(wanted);
        return;
      }
      // Inside a subagent the person folded it is still the thing asked
      // for: every fold around it opens, which the subagent records as the
      // person's own choice.
      for (
        let fold = found.parentElement?.closest("details");
        fold;
        fold = fold.parentElement?.closest("details")
      ) {
        fold.open = true;
      }
      const focused = wanted.open?.(found) ?? found;
      const view = found.closest(".conversation-scroll");
      if (view) markScrollIntent(view);
      found.scrollIntoView({ block: "center" });
      focused.focus();
    },
    [surface, maximize],
  );

  useLayoutEffect(() => {
    if (revealing === undefined) return;
    setRevealing(undefined);
    show(revealing);
  }, [revealing, show]);

  /** The last one asked for: one still being drawn gives way to it. */
  const wantedNow = useRef<Reveal | undefined>(undefined);
  return useCallback(
    (wanted: Reveal) => {
      wantedNow.current = wanted;
      // Where it is may not be in the document yet (`entryChunks.tsx`).
      const { entries } = latest.current;
      const drawing = wanted.within.flatMap((id) => {
        const drawn =
          surface.current && drawEntry(surface.current, lineage(entries, id));
        return drawn ? [drawn] : [];
      });
      if (drawing.length === 0) return show(wanted);
      void Promise.all(drawing).then(() => {
        if (wantedNow.current === wanted && surface.current) show(wanted);
      });
    },
    [surface, latest, show],
  );
}
