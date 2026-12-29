/**
 * What arrives and what leaves (`docs/design-language.md`, "Motion";
 * `docs/motion.md`): the one arrival, the one leaving, and what keeps a
 * thing that left drawn while it leaves.
 *
 * Every duration, curve, distance and scale is read off the tokens
 * (`styles/tokens.css`), which are the one place they are said; under Reduce
 * Motion the tokens' distances are zero and their scales one, so an arrival
 * and a leaving are their fade alone. Where the tokens are not there (a
 * test's document without the stylesheet) a duration is 0: nothing lingers
 * and nothing is animated.
 */

import { cubicBezier } from "./window/paneMotion";
import { rootProperty } from "./cssZoom";
import {
  cloneElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";

/** Closer than this (px) is the same place: sub-pixel rounding, not a move. */
export const STILL_PX = 0.5;

type Duration =
  | "--motion-instant"
  | "--motion-fast"
  | "--motion-base"
  | "--motion-slow"
  | "--motion-slower"
  | "--motion-exit";
type Curve = "--ease-enter" | "--ease-exit" | "--ease-standard" | "--ease-pop";
type Scale = "--motion-scale-in" | "--motion-scale-popover";

function milliseconds(name: string): number {
  const value = rootProperty(name);
  const n = Number.parseFloat(value);
  if (!Number.isFinite(n)) return 0;
  return /[0-9.]s$/u.test(value) && !value.endsWith("ms") ? n * 1000 : n;
}

/** A duration token, in milliseconds. */
export function motionMs(name: Duration): number {
  return milliseconds(name);
}

/**
 * How long a wait lasts before it is said (`--wait-after`), in milliseconds,
 * for a wait that is not drawn by the one component (`Waiting`): the status
 * bar's of a command that waits for a language server, a placeholder's
 * (`useWaitSaid`).
 */
export function waitAfterMs(): number {
  return milliseconds("--wait-after");
}

/**
 * Whether `waiting` has lasted long enough to be said (`--wait-after`), for
 * a wait said in the words of something that stands anyway (a field's
 * placeholder), where the one component is not drawn.
 */
export function useWaitSaid(waiting: boolean): boolean {
  const [said, setSaid] = useState(false);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setSaid(true);
    }, waitAfterMs());
    return () => {
      clearTimeout(timer);
      setSaid(false);
    };
  }, [waiting]);
  return waiting && said;
}

/** A curve token, as CSS says it. */
export function motionEase(name: Curve): string {
  const value = rootProperty(name).replace(/\s+/gu, " ");
  return value === "" ? "linear" : value;
}

/** A curve token as what script draws a move by, frame by frame. */
export function motionCurve(name: Curve): (t: number) => number {
  const points = /^cubic-bezier\((.+)\)$/u.exec(motionEase(name))?.[1];
  if (points === undefined) return (t) => t;
  const [x1, y1, x2, y2] = points.split(",").map(Number);
  return cubicBezier(x1, y1, x2, y2);
}

function number(name: string, fallback: number): number {
  const n = Number.parseFloat(rootProperty(name));
  return Number.isFinite(n) ? n : fallback;
}

/** How long `element` moves for, by the token `duration`; undefined: it does not move. */
function runsFor(
  element: HTMLElement,
  duration: Parameters<typeof motionMs>[0],
): number | undefined {
  const ms = motionMs(duration);
  return ms === 0 || typeof element.animate !== "function" ? undefined : ms;
}

/**
 * The arrival: fades in, rising `--motion-rise` and growing from `scale`,
 * over `--motion-base` on `--ease-enter`. A float rises half as far; what
 * has no room above it to rise in (a tab in its strip) does not.
 */
export function arrive(
  element: HTMLElement,
  options: {
    readonly scale?: Scale;
    readonly rises?: boolean;
    readonly delayMs?: number;
  } = {},
): Animation | undefined {
  const ms = runsFor(element, "--motion-base");
  if (ms === undefined) return undefined;
  const scale = options.scale ?? "--motion-scale-in";
  const rise =
    options.rises === false
      ? 0
      : number("--motion-rise", 0) *
        (scale === "--motion-scale-popover" ? 0.5 : 1);
  return element.animate(
    [
      {
        opacity: 0,
        transform: `translateY(${String(rise)}px) scale(${String(number(scale, 1))})`,
      },
      { opacity: 1, transform: "none" },
    ],
    {
      duration: ms,
      easing: motionEase("--ease-enter"),
      delay: options.delayMs ?? 0,
      fill: "backwards",
    },
  );
}

/**
 * The leaving: fades, half a rise down, in place, over `--motion-exit` on
 * `--ease-exit`, and stays faded until it is taken away.
 */
export function leave(element: HTMLElement): Animation | undefined {
  const ms = runsFor(element, "--motion-exit");
  if (ms === undefined) return undefined;
  return element.animate(
    [
      { opacity: 1, transform: "none" },
      {
        opacity: 0,
        transform: `translateY(${String(number("--motion-rise", 0) / 2)}px)`,
      },
    ],
    { duration: ms, easing: motionEase("--ease-exit"), fill: "forwards" },
  );
}

/**
 * What is already there answering again: it lifts a rise, dimmed, and comes
 * back, once, over `--motion-base`. Under Reduce Motion it only dims.
 */
export function nudge(element: HTMLElement): Animation | undefined {
  const ms = runsFor(element, "--motion-base");
  if (ms === undefined) return undefined;
  const still = { opacity: 1, transform: "none" };
  return element.animate(
    [
      still,
      {
        opacity: number("--dim", 1),
        transform: `translateY(${String(-number("--motion-rise", 0))}px)`,
      },
      still,
    ],
    { duration: ms, easing: motionEase("--ease-standard") },
  );
}

/**
 * `nudge` each time `again` grows: how many times what is drawn was said
 * again while it stands (`NoticeWire.again`, `OpenModal.again`).
 */
export function useNudge(
  drawn: () => HTMLElement | null | undefined,
  again: number,
): void {
  const answered = useRef(again);
  useEffect(() => {
    if (answered.current === again) return;
    answered.current = again;
    const element = drawn();
    if (element) nudge(element);
  });
}

/** A look turning into another in place: `--motion-fast`, standard. */
export function fade(
  element: HTMLElement,
  from: number,
  to: number,
): Animation | undefined {
  const ms = runsFor(element, "--motion-fast");
  if (ms === undefined) return undefined;
  return element.animate([{ opacity: from }, { opacity: to }], {
    duration: ms,
    easing: motionEase("--ease-standard"),
    fill: "forwards",
  });
}

export interface Lingering<T> {
  readonly item: T;
  /** Left the list: drawn for its leaving only, and takes no input. */
  readonly leaving: boolean;
}

/**
 * A list whose items stay for their leaving: one that is no longer in
 * `items` is kept where it was, marked `leaving`, for `--motion-exit`, then
 * dropped. One that comes back while it leaves is simply there again.
 * Whoever draws it gives a leaving item `inert` and plays `leave` on it
 * (`useLeave`).
 */
export function useLingering<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  /** Whether one that goes now, as it was last seen, stays for its leaving; `false`: it is gone. */
  lingers: (item: T) => boolean = () => true,
  /** How long its leaving takes. */
  over: Duration = "--motion-exit",
): readonly Lingering<T>[] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const merged = useRef<readonly { key: string; item: T }[]>([]);
  const leaving = useRef(new Map<string, { after: string | undefined }>());
  const held = useRef(new Map<string, T>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const now = new Set(items.map(keyOf));
  const ms = motionMs(over);
  merged.current.forEach(({ key, item }, index) => {
    if (now.has(key) || leaving.current.has(key)) return;
    if (ms === 0 || !lingers(item)) return;
    leaving.current.set(key, { after: merged.current[index - 1]?.key });
    held.current.set(key, item);
  });
  for (const key of [...leaving.current.keys()])
    if (now.has(key)) {
      leaving.current.delete(key);
      held.current.delete(key);
    }
  const out = items.map((item) => ({ key: keyOf(item), item, leaving: false }));
  for (const [key, { after }] of leaving.current) {
    const item = held.current.get(key) as T;
    const at =
      after === undefined ? -1 : out.findIndex((one) => one.key === after);
    out.splice(at + 1, 0, { key, item, leaving: true });
  }
  merged.current = out;

  const pending = [...leaving.current.keys()].join("\u0000");
  useEffect(() => {
    for (const key of leaving.current.keys()) {
      if (timers.current.has(key)) continue;
      timers.current.set(
        key,
        setTimeout(() => {
          timers.current.delete(key);
          leaving.current.delete(key);
          held.current.delete(key);
          // It has left: no longer one of what was drawn, or the next
          // render would find it gone a second time and keep it again.
          merged.current = merged.current.filter((one) => one.key !== key);
          redraw();
        }, ms),
      );
    }
    for (const [key, timer] of [...timers.current])
      if (!leaving.current.has(key)) {
        clearTimeout(timer);
        timers.current.delete(key);
      }
  }, [pending, ms]);
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
    },
    [],
  );
  return out;
}

/**
 * One thing that stays for its leaving: `value` while it is there, and its
 * last value, marked `leaving`, for `--motion-exit` after it went.
 */
export function useLingeringOne<T>(
  value: T | undefined,
): Lingering<T> | undefined {
  const all = useLingering(value === undefined ? [] : [value], () => "one");
  return all[0];
}

/**
 * Plays the leaving while `leaving`, on the element or on each it `holds`.
 * One that comes back before it has left turns round where it is: the
 * leaving runs backwards from there, and its arrival is not played again.
 */
export function useLeave(
  element: { readonly current: HTMLElement | null },
  leaving: boolean,
  holds = false,
): void {
  const played = useRef<readonly Animation[]>([]);
  useLayoutEffect(() => {
    const own = element.current;
    if (!leaving || own === null) return;
    const turn = () => {
      for (const animation of played.current) animation.reverse();
    };
    // Left again while it was still coming back: the same leaving goes on.
    if (played.current.some((one) => one.playState === "running")) turn();
    else
      played.current = (holds ? [...own.children] : [own])
        .map((one) => leave(one as HTMLElement))
        .filter((one) => one !== undefined);
    return turn;
  }, [element, leaving, holds]);
}

/**
 * One thing that stays for its leaving: drawn while it is given, and for
 * `--motion-exit` after it no longer is, as it last was, fading, `inert`
 * (it takes no key and no pointer) and marked `data-leaving`. Its arrival
 * is its own (its class's animation, or `arrive`).
 *
 * An element is itself marked and faded. A component is drawn in a box
 * that lays nothing out (`.mac-lingers`, `macos.css`; a `span`, so it may
 * stand inside a button), which is marked, and what it draws fades.
 */
export function Lingers({
  children,
}: {
  readonly children: ReactElement | null | undefined | false;
}) {
  const kept = useLingeringOne(
    children === null || children === false ? undefined : children,
  );
  const element = useRef<HTMLElement | null>(null);
  const leaving = kept?.leaving === true;
  const own = typeof kept?.item.type === "string";
  useLeave(element, leaving, !own);
  if (kept === undefined) return null;
  const mark = leaving ? { inert: true, "data-leaving": "" } : {};
  if (!own)
    return (
      <span ref={element} className="mac-lingers" {...mark}>
        {kept.item}
      </span>
    );
  const item = kept.item as ReactElement<{ ref?: Ref<HTMLElement> }>;
  const given = item.props.ref;
  return cloneElement(item as ReactElement<Record<string, unknown>>, {
    ref: (node: HTMLElement | null) => {
      element.current = node;
      if (typeof given === "function") given(node);
      else if (given !== undefined && given !== null) given.current = node;
    },
    ...mark,
  });
}

/**
 * Keyed elements, each staying for its leaving: one no longer given is
 * drawn as it last was, in a box that lays nothing out (`.mac-lingers`),
 * marked `data-leaving` and `inert`, for `over`, where it was. That box is
 * another place in the document, so the leaving is that sheet's rule
 * (`for-good`): one that comes back arrives anew.
 */
export function LingeringList({
  children,
  over,
}: {
  readonly children: readonly ReactElement[];
  readonly over?: Duration;
}) {
  const drawn = useLingering(
    children,
    (one) => String(one.key),
    undefined,
    over,
  );
  return (
    <>
      {drawn.map(({ item, leaving }) =>
        leaving ? (
          <div
            key={item.key}
            className="mac-lingers"
            data-leaving="for-good"
            inert
          >
            {item}
          </div>
        ) : (
          item
        ),
      )}
    </>
  );
}

/**
 * A count that changes: the old number fades out as the new fades in, in
 * the same box (`.mac-count`, `macos.css`); the box takes its new width at
 * once.
 */
export function Count({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string;
}) {
  const [was, gone] = useTurned(text);
  return (
    <span
      className={
        className === undefined ? "mac-count" : `mac-count ${className}`
      }
    >
      <span
        key={text}
        className="mac-count-now"
        data-turned={was === undefined ? undefined : ""}
      >
        {text}
      </span>
      {was === undefined ? null : (
        <span
          key={`was:${was}`}
          className="mac-count-was"
          aria-hidden="true"
          onAnimationEnd={gone}
        >
          {was}
        </span>
      )}
    </span>
  );
}

/**
 * What stood where `value` stands now, while it fades out as `value` fades
 * in; undefined once it is gone (the second, called as its fade ends), and
 * always when nothing moves.
 */
export function useTurned<T>(value: T): readonly [T | undefined, () => void] {
  const shown = useRef(value);
  const [was, setWas] = useState<{ readonly value: T }>();
  if (shown.current !== value) {
    const old = shown.current;
    shown.current = value;
    setWas(motionMs("--motion-fast") === 0 ? undefined : { value: old });
  }
  const gone = useCallback(() => {
    setWas(undefined);
  }, []);
  return [was?.value, gone];
}
