import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { failureWords } from "./failure";

/** How a page's reading of main went, while it has no answer. */
export interface PageReading {
  /** Why it did not come; nothing while it is read. */
  readonly failure: string | undefined;
  /** Read it again: it is waited for as at first. */
  readonly again: () => void;
}

/** `read`'s answer, or why it did not come, for as long as it is asked for. */
function answered<T>(
  read: Promise<T>,
  asked: () => boolean,
  take: (answer: T) => void,
  fail: (why: string) => void,
): void {
  read.then(
    (answer) => {
      if (asked()) take(answer);
    },
    (error: unknown) => {
      if (asked()) fail(failureWords(error));
    },
  );
}

/**
 * What a page or a sheet shows, read from main as it opens and given to `take`.
 * Both are kept by the caller (`useCallback`): another `read` is read at
 * once, and only the newest reading's answer is taken.
 *
 * It has no limit of its own: main answers from what it has. What main asks
 * another machine for, main limits.
 */
export function useReading<T>(
  read: () => Promise<T>,
  take: (answer: T) => void,
): PageReading {
  const [failure, setFailure] = useState<string>();
  const newest = useRef<object>(undefined);
  const again = useCallback(() => {
    const mine = {};
    newest.current = mine;
    setFailure(undefined);
    answered(read(), () => newest.current === mine, take, setFailure);
  }, [read, take]);
  useEffect(() => {
    again();
    return () => {
      newest.current = undefined;
    };
  }, [again]);
  return { failure, again };
}

/** One of several readings: under way, its answer, or why it did not come. */
export type ReadingOf<T> =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly answer: T }
  | { readonly kind: "failed"; readonly reason: string };

const READING = { kind: "reading" } as const;

/**
 * What is read of each of `ids`, each shown as it comes: a slow one holds
 * none of the others back. Both are kept by the caller (`useMemo`,
 * `useCallback`): another of either is read at once, and what the last ones
 * answer is dropped.
 */
export function useReadings<T>(
  ids: readonly string[],
  read: (id: string) => Promise<T>,
): ReadonlyMap<string, ReadingOf<T>> {
  const [came, setCame] = useState<{
    readonly of: readonly [readonly string[], typeof read];
    readonly readings: ReadonlyMap<string, ReadingOf<T>>;
  }>();
  useEffect(() => {
    let live = true;
    const readings = new Map<string, ReadingOf<T>>();
    const settle = (id: string, reading: ReadingOf<T>) => {
      readings.set(id, reading);
      setCame({ of: [ids, read], readings: new Map(readings) });
    };
    for (const id of ids)
      answered(
        read(id),
        () => live,
        (answer) => settle(id, { kind: "read", answer }),
        (reason) => settle(id, { kind: "failed", reason }),
      );
    return () => {
      live = false;
    };
  }, [ids, read]);
  return useMemo(() => {
    const now =
      came?.of[0] === ids && came.of[1] === read ? came.readings : undefined;
    return new Map(ids.map((id) => [id, now?.get(id) ?? READING]));
  }, [came, ids, read]);
}
