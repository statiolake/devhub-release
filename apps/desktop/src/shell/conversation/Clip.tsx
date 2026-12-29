/**
 * A readable view cut to a height, as a chat app cuts a long snippet: shown
 * up to `CLIP_HEIGHT`, its last lines fading out, with Show all under it.
 * Opened, it is shown whole, with Show less under it.
 *
 * Closed, the button they pressed stays where it was on screen, as whatever
 * opens or closes in the conversation does (`followScroll.ts`), and the next
 * line they read is the view's own end, not an entry further down.
 *
 * Whether a view is long is read from its box: what it holds is text,
 * diffs, checklists and images alike, and only the laid-out height says
 * whether they overflow.
 */

import { overflows } from "../scrollRoom";
import { onResize } from "../onResize";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { REVEAL_EVENT } from "./findInTranscript";

const clipped = (element: HTMLDivElement | null): HTMLDivElement => {
  if (!element) throw new Error("a clipped view was not mounted");
  return element;
};

/** What the button under long content says, by whether all of it shows. */
export const foldLabel = (open: boolean): string =>
  open ? "折りたたむ" : "すべて表示";

export function Clip({ children }: { readonly children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);

  // Long or not, re-read whenever the content's size changes.
  useLayoutEffect(() => {
    const element = clipped(box.current);
    const measure = () => {
      // Opened, the box is not cut, so it stays long until closed again.
      if (element.dataset.open !== undefined) return;
      setLong(overflows(element));
    };
    measure();
    return onResize([element, ...element.children], measure);
  }, [children]);

  // A match the find bar makes current inside the cut opens it.
  useEffect(() => {
    const element = clipped(box.current);
    const reveal = () => setOpen(true);
    element.addEventListener(REVEAL_EVENT, reveal);
    return () => element.removeEventListener(REVEAL_EVENT, reveal);
  }, []);

  return (
    <div
      className="conversation-clip"
      data-long={long || undefined}
      data-open={open || undefined}
    >
      <div
        ref={box}
        className="conversation-clip-box"
        data-open={open || undefined}
        data-find-fold=""
      >
        {children}
      </div>
      {long ? (
        <button
          type="button"
          className="mac-button conversation-clip-toggle"
          data-kind="quiet"
          data-size="small"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {foldLabel(open)}
        </button>
      ) : null}
    </div>
  );
}
