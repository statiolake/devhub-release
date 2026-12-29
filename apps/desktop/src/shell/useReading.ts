import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { failureWords } from "./failure";

/** Why something could not be read, and what reads it again. */
export interface Unread {
  readonly failure: string;
  /** Absent: another reading would fail alike, or there is nothing to read any more. */
  readonly again?: () => void;
}

/** How a page's reading of main went, while it has no answer. */
export interface PageReading extends Pick<Required<Unread>, "again"> {
  /** Why it did not come; nothing while it is read. */
  readonly failure: string | undefined;
}

/**
 * `read`'s answer, given to `take` while it is asked for: until what this
 * returns is called, which an effect does as it returns it. An answer that
 * comes later is dropped. A failure is `draw`n, in words, while it is asked
 * for, and `say`s itself whenever it comes. With neither, it is the
 * document's (`rootFailureHandler.ts`).
 */
export function whileAsked<T>(
  read: Promise<T>,
  take: (answer: T) => void,
  failed?: {
    readonly draw?: (why: string) => void;
    readonly say?: (error: unknown) => void;
  },
): () => void {
  let asked = true;
  void read.then(
    (answer) => {
      if (asked) take(answer);
    },
    failed === undefined
      ? undefined
      : (error: unknown) => {
          if (asked) failed.draw?.(failureWords(error));
          failed.say?.(error);
        },
  );
  return () => {
    asked = false;
  };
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
  const stop = useRef<() => void>(undefined);
  const again = useCallback(() => {
    stop.current?.();
    setFailure(undefined);
    stop.current = whileAsked(read(), take, { draw: setFailure });
  }, [read, take]);
  useEffect(() => {
    again();
    return () => stop.current?.();
  }, [again]);
  return { failure, again };
}

/** One of several readings: under way, its answer, or why it did not come. */
export type ReadingOf<T> =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly answer: T }
  | ({ readonly kind: "failed" } & Unread);

const READING = { kind: "reading" } as const;

/**
 * What is read of each of `ids`, each shown as it comes: a slow one holds
 * none of the others back. Both are kept by the caller (`useMemo`,
 * `useCallback`): another of either is read at once, and what the last ones
 * answer is dropped.
 */
export function useReadings<Id extends string, T>(
  ids: readonly Id[],
  read: (id: Id) => Promise<T>,
): ReadonlyMap<Id, ReadingOf<T>> {
  const [came, setCame] = useState<{
    readonly of: readonly [readonly Id[], typeof read];
    readonly readings: ReadonlyMap<Id, ReadingOf<T>>;
  }>();
  useEffect(() => {
    const readings = new Map<Id, ReadingOf<T>>();
    const settle = (id: Id, reading: ReadingOf<T>) => {
      readings.set(id, reading);
      setCame({ of: [ids, read], readings: new Map(readings) });
    };
    const stops = ids.map((id) =>
      whileAsked(read(id), (answer) => settle(id, { kind: "read", answer }), {
        draw: (failure) => settle(id, { kind: "failed", failure }),
      }),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [ids, read]);
  return useMemo(() => {
    const now =
      came?.of[0] === ids && came.of[1] === read ? came.readings : undefined;
    return new Map(ids.map((id) => [id, now?.get(id) ?? READING]));
  }, [came, ids, read]);
}
