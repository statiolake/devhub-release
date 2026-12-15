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

import {
  cloneElement,
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from "react";

type Duration =
  | "--motion-instant"
  | "--motion-fast"
  | "--motion-base"
  | "--motion-slow"
  | "--motion-slower"
  | "--motion-exit";
type Curve =
  | "--ease-enter"
  | "--ease-exit"
  | "--ease-standard"
  | "--ease-emphasized"
  | "--ease-pop";
type Scale = "--motion-scale-in" | "--motion-scale-popover";

function token(name: string): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}

/** A duration token, in milliseconds. */
export function motionMs(name: Duration): number {
  const value = token(name);
  const n = Number.parseFloat(value);
  if (!Number.isFinite(n)) return 0;
  return /[0-9.]s$/u.test(value) && !value.endsWith("ms") ? n * 1000 : n;
}

/** A curve token, as CSS says it. */
export function motionEase(name: Curve): string {
  const value = token(name).replace(/\s+/gu, " ");
  return value === "" ? "linear" : value;
}

function number(name: string, fallback: number): number {
  const n = Number.parseFloat(token(name));
  return Number.isFinite(n) ? n : fallback;
}

function animates(element: HTMLElement): boolean {
  return typeof element.animate === "function";
}

/**
 * The arrival: fades in, rising `--motion-rise` and growing from `scale`,
 * over `--motion-base` on `--ease-enter`. A float rises half as far.
 */
export function arrive(
  element: HTMLElement,
  options: { readonly scale?: Scale; readonly delay?: number } = {},
): Animation | undefined {
  const ms = motionMs("--motion-base");
  if (ms === 0 || !animates(element)) return undefined;
  const scale = options.scale ?? "--motion-scale-in";
  const rise =
    number("--motion-rise", 0) * (scale === "--motion-scale-popover" ? 0.5 : 1);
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
      delay: options.delay ?? 0,
      fill: "backwards",
    },
  );
}

/**
 * The leaving: fades, half a rise down, in place, over `--motion-exit` on
 * `--ease-exit`, and stays faded until it is taken away.
 */
export function leave(element: HTMLElement): Animation | undefined {
  const ms = motionMs("--motion-exit");
  if (ms === 0 || !animates(element)) return undefined;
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

/** A look turning into another in place: `--motion-fast`, standard. */
export function fade(
  element: HTMLElement,
  from: number,
  to: number,
): Animation | undefined {
  const ms = motionMs("--motion-fast");
  if (ms === 0 || !animates(element)) return undefined;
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
  /** Whether one that goes now stays for its leaving; `false`: it is gone. */
  lingers = true,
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
    if (ms === 0 || !lingers) return;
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

/** Plays the leaving on the element while `leaving`. */
export function useLeave(
  element: { readonly current: HTMLElement | null },
  leaving: boolean,
): void {
  useEffect(() => {
    if (!leaving || element.current === null) return;
    const animation = leave(element.current);
    return () => animation?.cancel();
  }, [element, leaving]);
}

/**
 * One thing that stays for its leaving: drawn while it is given, and for
 * `--motion-exit` after it no longer is, as it last was, fading, `inert`
 * (it takes no key and no pointer) and marked `data-leaving`. Its arrival
 * is its own (its class's animation, or `arrive`).
 *
 * An element is itself marked and faded. A component is drawn in a box
 * that lays nothing out (`.mac-lingers`, `macos.css`; a `span`, so it may
 * stand inside a button), which is marked, and what it draws fades by that
 * sheet's rule.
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
  useLeave(element, leaving && own);
  if (kept === undefined) return null;
  const mark = leaving ? { inert: true, "data-leaving": "" } : {};
  if (!own)
    return (
      <span className="mac-lingers" {...mark}>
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
 * marked `data-leaving` and `inert`, for `over`, where it was.
 */
export function LingeringList({
  children,
  over,
}: {
  readonly children: readonly ReactElement[];
  readonly over?: Duration;
}) {
  const drawn = useLingering(children, (one) => String(one.key), true, over);
  return (
    <>
      {drawn.map(({ item, leaving }) =>
        leaving ? (
          <div key={item.key} className="mac-lingers" data-leaving="" inert>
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
  const shown = useRef(text);
  const [was, setWas] = useState<string>();
  if (shown.current !== text) {
    const old = shown.current;
    shown.current = text;
    if (motionMs("--motion-fast") > 0) setWas(old);
  }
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
          onAnimationEnd={() => {
            setWas(undefined);
          }}
        >
          {was}
        </span>
      )}
    </span>
  );
}
