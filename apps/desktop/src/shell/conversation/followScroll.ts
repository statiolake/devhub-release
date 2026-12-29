/**
 * Following the newest output, and only while the person is there.
 *
 * The rule is one sentence: the transcript follows new output while it is
 * scrolled to the bottom, and stays exactly where it is otherwise. "At the
 * bottom" is re-read from the scroller on every scroll the person makes, so
 * scrolling up is what stops following and scrolling back down is what
 * resumes it — there is no mode to toggle and no timer.
 *
 * What moves the content without the person scrolling — output arriving, the
 * pane being resized, an off-screen entry being laid out for the first time
 * (`content-visibility`) — changes nothing about that answer: a following
 * transcript is put back at the bottom, and one that is not is held in place
 * by the browser's own scroll anchoring (`overflow-anchor`), which is what
 * keeps the entry being read still under a reflow. Safari has none: there the
 * entry is put back where it was once the content is laid out, before it is
 * painted (`holdsStill`).
 *
 * Only the person leaves the end. Content moves the scroll position without
 * anybody scrolling, and in both directions: what shrinks at the end (a
 * "sending" bubble replaced by its echo, the composer emptied by a send, an
 * entry drawn smaller than the room `content-visibility` kept for it) clamps
 * the position up, and a scroll event is read a frame after the layout it
 * came from — by which time something else may have grown that nothing has
 * followed yet (a diagram, a picture, a cut message's Show all). Read as a direction, that was "the
 * person scrolled up, away from the end", and the transcript stopped
 * following on every send. So a scroll leaves the end only while the person
 * is scrolling: a wheel or trackpad turned up, a key that scrolls, a press on
 * the scroller (its scrollbar, a drag selection running past an edge), a
 * touch — or code that moves the view on the person's behalf (find, a
 * reveal) saying so with `markScrollIntent`. Any other scroll of a following
 * transcript is put back at the end.
 *
 * What the person opens or closes stays where they pressed it
 * (`disclosurePressed`), and what it holds grows and shrinks below it. To open
 * something is to read it, as scrolling up is: the end is not followed again
 * until they go to it, send a message, or close what they opened with the end
 * in view. Closed at the end, there may be less than a view of transcript under what was pressed:
 * the room that takes is kept empty until something fills it, or they scroll
 * up from it (`floor`).
 *
 * Growth is followed by watching the transcript's border box, padding
 * included, and the scroller's own box — new output included: the follow is
 * made when the browser reports the box grown, after its layout and before
 * it paints, never from React's commit, where reading the end forced a
 * layout of the whole document for every frame drawn (measured: 12 % of the
 * document's thread with three conversations streaming,
 * `docs/decisions/window.md`). While following, scroll anchoring is off (`data-following`): the end
 * is the anchor then, and the browser holding some line still would only pull
 * against it.
 *
 * Given `arrivals` (`useFreshEntries`), the follow to an entry that arrived
 * is shown as a glide, not a jump (`followGlide.ts`); the scroll position is
 * the real one at once either way. Growth that is not an arrival — an answer
 * streaming in, a picture decoded — is followed as before. A transcript that
 * is not following is not moved by an arrival at all.
 *
 * A hidden surface (a parked Agent in the pool) has no box, so nothing it
 * reports means anything: its scrolls and resizes are ignored, and where it
 * was is put back when it is shown again — by entry, not by pixel, because the
 * pane may have been resized while it was parked.
 *
 * Given `kept`, where it was is also kept when the surface unmounts (its
 * Workspace's pages discarded, `shell/window/keptViews.ts`), and the
 * surface made again under the same name starts there, not following: put
 * back on its entry as soon as that entry is drawn, which the chunks fill
 * first (`opensAt`, `entryChunks.tsx`).
 */

import { firstHolding } from "../../model/firstHolding";
import { roomBelow } from "../scrollRoom";
import { isNowhere } from "../window/focusAt";
import { ownPixels } from "../cssZoom";
import { typesText } from "../typesText";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { isChunk, topLevelEntry, UNFILLED } from "./chunkElements";
import { followGlide, type FollowGlide } from "./followGlide";
import { keepView, peekView, takeView } from "../window/keptViews";

/** How close to the end still counts as the end: sub-pixel scroll positions. */
export const BOTTOM_SLACK_PX = 2;

/**
 * How long after the person's last wheel turn, key or touch a scroll is still
 * theirs: a smooth scroll or a trackpad's momentum runs on after its input.
 * Each scroll that arrives in the window extends it.
 */
export const INTENT_MS = 250;

/** What `markScrollIntent` sends the scroller. */
export const SCROLL_INTENT_EVENT = "devhub-scroll-intent";

/**
 * Code is about to move `scroller` for the person (find's next match, a
 * request revealed): the move is theirs, and leaves the end if it goes away
 * from it.
 */
export function markScrollIntent(scroller: Element): void {
  scroller.dispatchEvent(new Event(SCROLL_INTENT_EVENT));
}

/** Keys that scroll a view, when the keyboard is not in a field. */
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/**
 * Whether `target` uses the keys that scroll a view itself. Wider than where
 * text is typed (`typesText`): an arrow moves between radios and along a
 * range, and Space ticks a checkbox.
 */
function usesScrollKeys(target: EventTarget | null): boolean {
  return (
    typesText(target) ||
    (target instanceof Element && target.matches("input, select"))
  );
}

/**
 * The control `event` presses to open or close a part of the transcript: a
 * disclosure's summary, or a button that says whether what it opens is
 * (`aria-expanded`). Not one that opens a float over the page.
 */
function disclosurePressed(
  event: Event,
): { readonly control: Element; readonly closes: boolean } | undefined {
  if (!(event.target instanceof Element)) return undefined;
  const control = event.target.closest("summary, button, a, input, [role]");
  if (control instanceof HTMLElement && control.matches("summary"))
    return {
      control,
      closes: (control.parentElement as HTMLDetailsElement).open,
    };
  const expanded = control?.getAttribute("aria-expanded");
  if (control == null || expanded == null) return undefined;
  if (control.hasAttribute("aria-haspopup")) return undefined;
  return { control, closes: expanded === "true" };
}

export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export function isAtBottom(metrics: ScrollMetrics): boolean {
  return roomBelow(metrics) <= BOTTOM_SLACK_PX;
}

/** Where a person was reading: an entry, and how far into it the top edge was. */
interface Anchor {
  readonly entry: string;
  readonly offset: number;
}

/** The scroller and what it holds, which a layout effect finds in place. */
function mounted(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
): { readonly element: HTMLElement; readonly inner: HTMLElement } {
  const element = scroller.current;
  const inner = content.current;
  if (!element || !inner)
    throw new Error("the conversation's scroller was not mounted");
  return { element, inner };
}

/**
 * How far down `scroller`'s content `element` is. Added up through its offset
 * parents: a chunk the browser may skip is its entries' offset parent (its
 * containment makes it one), and the last chunk, never skipped, is not.
 */
function topIn(scroller: HTMLElement, element: HTMLElement): number {
  let top = 0;
  for (
    let at: Element | null = element;
    at instanceof HTMLElement && at !== scroller;
    at = at.offsetParent
  )
    top += at.offsetTop;
  return top;
}

/**
 * The first element of `elements` whose bottom is below `top`. They are in
 * document order, so their offsets ascend: a binary search.
 */
function firstBelow(
  scroller: HTMLElement,
  elements: HTMLCollection,
  top: number,
): HTMLElement | undefined {
  const at = firstHolding(0, elements.length, (index) => {
    const element = elements[index] as HTMLElement;
    return topIn(scroller, element) + element.offsetHeight > top;
  });
  return elements[at] as HTMLElement | undefined;
}

/**
 * The first top-level entry whose bottom is below the scroller's top edge,
 * looking into the chunk it is in (`chunkElements.ts`); in a chunk not
 * filled yet, the first entry that will be drawn in it.
 */
function anchorOf(
  scroller: HTMLElement,
  content: HTMLElement,
): Anchor | undefined {
  const top = scroller.scrollTop;
  let found = firstBelow(scroller, content.children, top);
  while (
    found !== undefined &&
    isChunk(found) &&
    !found.hasAttribute(UNFILLED)
  ) {
    found = firstBelow(scroller, found.children, top);
  }
  if (!found) return undefined;
  const entry = found.dataset.entryId ?? found.getAttribute(UNFILLED);
  if (entry === null) return undefined;
  return { entry, offset: top - topIn(scroller, found) };
}

/** Put the view back on `anchor`: whether its entry is drawn to be. */
function restore(
  scroller: HTMLElement,
  content: HTMLElement,
  anchor: Anchor,
): boolean {
  const element = topLevelEntry(content, anchor.entry);
  if (element === undefined) return false;
  scroller.scrollTop = topIn(scroller, element) + anchor.offset;
  return true;
}

/** Whether the browser keeps what is read where it is as the content above it changes. */
function holdsStill(scroller: HTMLElement): boolean {
  return "overflowAnchor" in scroller.style;
}

export interface FollowScroll {
  /**
   * Whether new output will be followed: the transcript is at its end. When it
   * is not, the surface offers the way back down (`jumpToLatest`).
   */
  readonly following: boolean;
  /** Whether output arrived since the transcript stopped following. */
  readonly unseen: boolean;
  /** Scroll to the end, which resumes following. Sending a message does this. */
  readonly jumpToLatest: () => void;
  /** The entry of the kept place it opens on; nothing when it opens at its end. */
  readonly opensAt: string | undefined;
}

/** The entry a surface made under `kept` will open on (`opensAt`); nothing: its end. */
export function keptEntry(kept: string): string | undefined {
  return peekView<Anchor>(kept)?.entry;
}

export function useFollowScroll({
  scroller,
  content,
  hidden,
  revision,
  arrivals,
  kept,
}: {
  readonly scroller: RefObject<HTMLElement | null>;
  readonly content: RefObject<HTMLElement | null>;
  readonly hidden: boolean;
  /** Changes whenever the transcript does: new output to follow, or to flag. */
  readonly revision: unknown;
  /**
   * Counts the draws in which an entry arrived (`useFreshEntries`), read
   * after them: a follow in such a draw glides. `content` must then be in a
   * box that clips its block overflow (`.conversation-follow`).
   */
  readonly arrivals?: RefObject<number>;
  /** The name its view is kept under while it is not mounted (`keptViews.ts`). */
  readonly kept?: string;
}): FollowScroll {
  // Where it was when a surface of the same name went: held there.
  const [restored] = useState(() =>
    kept === undefined ? undefined : takeView<Anchor>(kept),
  );
  const [following, setFollowing] = useState(restored === undefined);
  const [unseen, setUnseen] = useState(false);
  // Read by the observers without re-subscribing them on every change.
  const followingNow = useRef(restored === undefined);
  const anchor = useRef<Anchor | undefined>(restored);
  /** The kept place, until its entry is drawn and the view is put on it. */
  const pending = useRef<Anchor | undefined>(restored);
  const glide = useRef<FollowGlide | undefined>(undefined);
  /**
   * The draw just made: `added` an entry, whose follow glides, or only
   * changed what is there, which glides where it made the end move up.
   */
  const drew = useRef<"added" | "changed" | undefined>(undefined);
  /**
   * Where the end was, as last followed: a transcript that shrank has had
   * its scroll clamped by the time anything can ask.
   */
  const endWas = useRef<number | undefined>(undefined);
  /**
   * What the person opened or closed last, until they scroll. Opened, the end
   * is not followed; closed (`top`), it stays there on screen, until an entry
   * arrives.
   */
  const pressedAt = useRef<
    | {
        readonly control: Element;
        readonly top: number | undefined;
      }
    | undefined
  >(undefined);

  const toBottom = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    endWas.current = element.scrollTop;
  }, [scroller]);

  const setFollowingNow = useCallback(
    (value: boolean) => {
      followingNow.current = value;
      scroller.current?.toggleAttribute("data-following", value);
    },
    [scroller],
  );

  // The person's scrolls, and the resizes nobody made.
  useLayoutEffect(() => {
    const { element, inner } = mounted(scroller, content);
    element.toggleAttribute("data-following", followingNow.current);
    /** The kept place put back, once there is a box and its entry is drawn. */
    const putBack = () => {
      const at = pending.current;
      if (at === undefined || element.clientHeight === 0) return;
      if (restore(element, inner, at)) pending.current = undefined;
    };
    putBack();
    // The least the content's box is tall, in the box around it where there
    // is one: the content's own is watched, and is what grew.
    const floor =
      inner.parentElement === element ? inner : inner.parentElement!;
    let floorAt: number | undefined;
    const setFloor = (to: number | undefined) => {
      floorAt = to;
      floor.style.minHeight = to === undefined ? "" : `${String(to)}px`;
    };
    let width = element.clientWidth;
    /** The view rests where it is: followed on from the end (`follows`), or held by what it shows. */
    const restsHere = (follows: boolean, atEnd: boolean) => {
      setFollowingNow(follows);
      endWas.current = follows ? element.scrollTop : undefined;
      anchor.current = follows ? undefined : anchorOf(element, inner);
      setFollowing(atEnd);
      // The way down is for an end out of view.
      if (atEnd) setUnseen(false);
    };

    /** What was pressed is kept where it was as its part closes, and the end left or come to. */
    const holdPressed = () => {
      const held = pressedAt.current!;
      if (held.top !== undefined && held.control.isConnected) {
        const by = ownPixels(
          element,
          held.control.getBoundingClientRect().top - held.top,
        );
        const to = element.scrollTop + by;
        if (by > 0) setFloor(to + element.clientHeight);
        if (by !== 0) element.scrollTop = to;
      }
      const atEnd = isAtBottom(element);
      const follows = atEnd && held.top !== undefined;
      restsHere(follows, atEnd);
    };
    const onClick = (event: Event) => {
      const found = disclosurePressed(event);
      if (found === undefined) return;
      // Read above the end, what opens grows below it by itself.
      if (
        !found.closes &&
        !followingNow.current &&
        pressedAt.current === undefined
      )
        return;
      // A summary's part is below it, so it is moved only by there being too
      // little left under it.
      if (found.closes && found.control.matches("summary"))
        setFloor(element.scrollTop + element.clientHeight);
      pressedAt.current = {
        control: found.control,
        top: found.closes
          ? found.control.getBoundingClientRect().top
          : undefined,
      };
    };
    const gliding = followGlide(inner);
    glide.current = gliding;
    /** Until when a scroll is the person's; a press holds it open. */
    let intentUntil = -Infinity;
    let pressed = false;
    const intends = (ms = INTENT_MS) => {
      intentUntil = Math.max(intentUntil, performance.now() + ms);
    };
    const intending = () => pressed || performance.now() < intentUntil;
    const onScroll = () => {
      if (element.clientHeight === 0) return;
      // The kept place not put back yet: only the person moves the view
      // from it, and then it is theirs.
      if (pending.current !== undefined) {
        if (!intending()) return;
        pending.current = undefined;
      }
      const atBottom = isAtBottom(element);
      if (followingNow.current && !intending()) {
        if (!atBottom) toBottom();
        return;
      }
      // A smooth scroll or momentum still running is still theirs.
      if (intending()) {
        intends(INTENT_MS / 2);
        pressedAt.current = undefined;
      } else if (pressedAt.current !== undefined) return;
      if (floorAt !== undefined)
        setFloor(Math.min(floorAt, element.scrollTop + element.clientHeight));
      restsHere(atBottom, atBottom);
    };
    const onResize = () => {
      if (element.clientHeight === 0) return;
      putBack();
      const made = drew.current;
      drew.current = undefined;
      if (element.clientWidth !== width) {
        // Everything is another height now.
        width = element.clientWidth;
        pressedAt.current = undefined;
        setFloor(undefined);
      }
      // Closed at the end: what is written past its room is followed again.
      if (
        pressedAt.current?.top !== undefined &&
        followingNow.current &&
        made !== undefined &&
        (floorAt === undefined || inner.offsetHeight > floorAt)
      )
        pressedAt.current = undefined;
      // What was pressed is on view, so closing it never leaves a whole view
      // empty: that is entries taken away (a rewind).
      if (
        floorAt !== undefined &&
        floorAt - inner.offsetHeight >= element.clientHeight
      ) {
        pressedAt.current = undefined;
        setFloor(undefined);
      }
      if (pressedAt.current !== undefined) {
        holdPressed();
        return;
      }
      if (!followingNow.current) {
        if (anchor.current !== undefined && !holdsStill(element))
          restore(element, inner, anchor.current);
        return;
      }
      const before = Math.max(endWas.current ?? 0, element.scrollTop);
      toBottom();
      const by = element.scrollTop - before;
      if (made === "added" || (made === "changed" && by < 0))
        glide.current?.follow(by);
    };
    // A wheel turned down at the end cannot leave it: only up is intent.
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 || !followingNow.current) intends();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!SCROLL_KEYS.has(event.key) || usesScrollKeys(event.target)) return;
      const target = event.target;
      const here =
        isNowhere(target) ||
        (target instanceof Element &&
          element.contains(target) &&
          // Space presses what it is on.
          !(event.key === " " && target.closest("summary, button, a")));
      if (here) intends(INTENT_MS * 2);
    };
    // A press on the scroller's own box is its scrollbar (or the margin
    // beside the column): held, whatever scrolls is the drag. A press on the
    // words is a selection, which scrolls only once dragged past an edge.
    let pressing = false;
    const onPress = (event: Event) => {
      pressing = true;
      pressed = event.target === element;
    };
    // A finger on the scroller scrolls it, wherever it is put down.
    const onTouch = () => {
      pressing = true;
      pressed = true;
    };
    const onDrag = (event: PointerEvent) => {
      if (!pressing || pressed) return;
      const box = element.getBoundingClientRect();
      if (event.clientY < box.top || event.clientY > box.bottom) intends();
    };
    const onRelease = () => {
      if (!pressing) return;
      if (pressed) intends();
      pressing = false;
      pressed = false;
    };
    const onIntent = () => intends();
    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("pointerdown", onPress);
    // Before the press is answered: where things are now is what is kept.
    element.addEventListener("click", onClick, true);
    element.addEventListener("touchstart", onTouch, { passive: true });
    element.addEventListener(SCROLL_INTENT_EVENT, onIntent);
    window.addEventListener("pointermove", onDrag, { passive: true });
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    window.addEventListener("touchend", onRelease);
    document.addEventListener("keydown", onKey, true);
    const observer = new ResizeObserver(onResize);
    observer.observe(element);
    // The border box, padding included.
    observer.observe(inner, { box: "border-box" });
    return () => {
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("pointerdown", onPress);
      element.removeEventListener("click", onClick, true);
      element.removeEventListener("touchstart", onTouch);
      element.removeEventListener(SCROLL_INTENT_EVENT, onIntent);
      window.removeEventListener("pointermove", onDrag);
      window.removeEventListener("pointerup", onRelease);
      window.removeEventListener("pointercancel", onRelease);
      window.removeEventListener("touchend", onRelease);
      document.removeEventListener("keydown", onKey, true);
      observer.disconnect();
      setFloor(undefined);
      gliding.finish();
      if (glide.current === gliding) glide.current = undefined;
    };
  }, [scroller, content, toBottom, setFollowingNow]);

  // Unmounted: where it was, kept for the surface made again.
  useLayoutEffect(
    () => () => {
      if (kept === undefined) return;
      keepView(
        kept,
        followingNow.current ? undefined : (pending.current ?? anchor.current),
      );
    },
    [kept],
  );

  // New output, and being shown again. A following transcript is taken to
  // the end when its box is reported changed (above); a draw that added an
  // entry, or took room away, has that follow glide. Otherwise new output is flagged, and a
  // surface coming back from the pool is put back on the entry it was
  // showing. Nothing here reads the layout.
  const seenRevision = useRef(revision);
  const seenArrivals = useRef(arrivals?.current);
  const wasHidden = useRef(hidden);
  useLayoutEffect(() => {
    if (hidden) {
      wasHidden.current = true;
      glide.current?.finish();
      return;
    }
    const { element, inner } = mounted(scroller, content);
    const arrived = seenRevision.current !== revision;
    const shown = wasHidden.current;
    seenRevision.current = revision;
    wasHidden.current = false;
    const counted = arrivals?.current;
    const newEntry = counted !== seenArrivals.current;
    seenArrivals.current = counted;
    if (newEntry && pressedAt.current?.top !== undefined)
      pressedAt.current = undefined;
    if (followingNow.current) {
      // What arrived while the surface was set aside is not news when it is
      // shown again (`useNoReplayOnShow`): only a draw seen arriving glides.
      drew.current =
        !arrived || shown ? undefined : newEntry ? "added" : "changed";
      return;
    }
    if (shown && anchor.current && pending.current === undefined)
      restore(element, inner, anchor.current);
    if (arrived) setUnseen(true);
  }, [revision, hidden, scroller, content, setFollowingNow, arrivals]);

  const jumpToLatest = useCallback(() => {
    // A jump is a jump: a glide still running ends on the layout first.
    glide.current?.finish();
    pressedAt.current = undefined;
    setFollowingNow(true);
    anchor.current = undefined;
    setFollowing(true);
    setUnseen(false);
    toBottom();
  }, [toBottom, setFollowingNow]);

  return { following, unseen, jumpToLatest, opensAt: restored?.entry };
}
