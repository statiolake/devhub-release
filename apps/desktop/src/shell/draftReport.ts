/**
 * What the person was typing in a field and has not sent, told to main, which
 * keeps it (`docs/drafts.md`): the one way of any field's.
 */

import { whileAsked } from "./useReading";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  draftKey,
  draftOf,
  newDraftPictureId,
  type DraftFor,
  type DraftLeft,
} from "../model/draft";
import { wordsWritten, writtenKey, type WrittenIn } from "./draftBook";
import { useSame } from "./useSame";
import { shellBridge } from "./window/bridge";

/**
 * How far apart a draft's changes are reported to main as they are typed: when
 * DevHub is killed, no more than what was typed for this long is lost.
 */
export const DRAFT_REPORT_MS = 400;

/** How a field hears that its draft was gone on with on a phone. */
export interface Elsewhere {
  /** Hear the words it is now; answers the unlistening. */
  readonly heard: (listener: (words: string) => void) => () => void;
  /** The field holds `words` now, and nothing else; false: it cannot. */
  readonly take: (words: string) => boolean;
}

/** How a field begins that is drawn before main says what it has. */
export interface Beginning {
  /** Keep `words`, typed into `field`, after what main has; answers that. */
  readonly begin: (field: string, words: string) => Promise<string>;
  /** Put what main has, never empty, ahead of what the field holds. */
  readonly bring: (kept: string) => void;
}

/** A name for a field, for main to know its words by. */
const newField = () => ({ kind: "field", name: newDraftPictureId() }) as const;

/**
 * Tell main a composer's draft (`save`): a change at once, or `DRAFT_REPORT_MS`
 * after the last report with all that was typed by then; and at once when
 * `flush` is called, the composer goes away or the page is unloaded. Until main's own copy is `known` nothing is said to be the
 * draft, so an empty composer drawn before the answer cannot wipe the one it is
 * about to be given; what is typed by then is said to come after it (`begin`),
 * and `bring` is given what it comes after, once, from whichever answers. Nothing
 * that main already has is reported again. What the field holds is in the page's
 * book from the moment it is typed (`draftBook.ts`), at `written`. `flushNext` makes the next change go at once. `over` ends
 * the draft at once, drawn still or not: what was in the field is not reported
 * as it goes away. The field is the caller's to empty.
 *
 * A draft gone on with elsewhere (`elsewhere`) is put in the field in place of
 * what it holds, while all of that is main's already. Where the field holds more,
 * which was not known where the other was written, both stay: the other's words
 * go ahead of the field's, and main is told so at once. Its report never
 * replaces words that were not in the field.
 */
export function useDraftReport(
  /** Whose it is in the page's book. */
  written: WrittenIn,
  words: string,
  known: string | undefined,
  save: DraftPlace["save"],
  failed: (error: unknown) => void,
  elsewhere?: Elsewhere,
  beginning?: Beginning,
): {
  readonly flush: () => void;
  readonly flushNext: () => void;
  readonly over: () => void;
  /** The draft main is to have once a message took the rest: `rest` (`Drafts.sending`). */
  readonly left: (rest: string) => DraftLeft;
} {
  const at = useSame(written, writtenKey);
  const latest = useRef(words);
  latest.current = words;
  /** What main was last told, or `undefined` before its copy is known. */
  const told = useRef<string | undefined>(undefined);
  const begins = useRef(beginning);
  useLayoutEffect(() => {
    begins.current = beginning;
  });
  const [field] = useState(newField);
  /** What was last said to come after main's, while that has no answer. */
  const begun = useRef<string | undefined>(undefined);
  /** What was written elsewhere last, before main's copy was known, which may be the older. */
  const early = useRef<string | undefined>(undefined);
  const wentOn = useRef<(text: string) => void>(() => {});
  const isKnown = useCallback(
    (kept: string) => {
      told.current = draftOf([kept, begun.current ?? ""]);
      begun.current = undefined;
      if (begins.current !== undefined) {
        // The field's words are the draft's, whether or not it is still drawn.
        wordsWritten(field, "");
        wordsWritten(at, draftOf([kept, latest.current]));
        if (kept !== "") begins.current.bring(kept);
      }
      const since = early.current;
      early.current = undefined;
      if (since !== undefined && !kept.includes(since)) wentOn.current(since);
    },
    [at, field],
  );
  const copy = useRef(known);
  useLayoutEffect(() => {
    copy.current = known;
    // Asked with what was typed, main answers what that comes after, which
    // `known` may have been read before or after.
    if (known === undefined || told.current !== undefined) return;
    if (begun.current === undefined) isKnown(known);
  }, [known, isKnown]);
  /** Runs for `DRAFT_REPORT_MS` from a report: the next one waits for it. */
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** There is something to report once `timer` has run. */
  const due = useRef(false);
  const flushDue = useRef(() => {});
  const wait = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (due.current) flushDue.current();
    }, DRAFT_REPORT_MS);
  }, []);
  const soon = useRef(false);
  /** How many reports main has not answered. */
  const saving = useRef(0);
  const tell = useCallback(
    (text: string) => {
      told.current = text;
      wordsWritten(at, text);
      wait();
      saving.current += 1;
      void save(text)
        .catch(failed)
        .finally(() => {
          saving.current -= 1;
        });
    },
    [at, save, failed, wait],
  );
  const flush = useCallback(() => {
    due.current = false;
    soon.current = false;
    const text = latest.current;
    if (told.current === undefined) {
      const begin = begins.current?.begin;
      if (begin === undefined || text === (begun.current ?? "")) return;
      begun.current = text;
      wait();
      begin(field.name, text).then(
        (kept) => {
          // Drawn in the field at once: told in between, the words there
          // would be the whole draft, without what they come after.
          if (told.current === undefined) flushSync(() => isKnown(kept));
        },
        (error: unknown) => {
          failed(error);
          // Not kept: said again as it changes, or once main's is known.
          if (told.current !== undefined || begun.current !== text) return;
          begun.current = undefined;
          if (copy.current !== undefined) isKnown(copy.current);
        },
      );
      return;
    }
    if (text === told.current) return;
    tell(text);
  }, [tell, wait, failed, field, isKnown]);
  useLayoutEffect(() => {
    flushDue.current = flush;
  }, [flush]);
  const drawn = useRef(words);
  useLayoutEffect(() => {
    // As the field is first drawn, the book has more than it.
    if (drawn.current === words) return;
    drawn.current = words;
    // What main has is not known: they are not the draft, but come after it.
    const joined = told.current !== undefined || begins.current === undefined;
    if (joined) wordsWritten(field, "");
    wordsWritten(joined ? at : field, words);
  }, [at, field, words]);
  const seen = useRef(words);
  useEffect(() => {
    // Main's copy being known changes no word: what it brings is drawn next.
    const changed = seen.current !== words;
    seen.current = words;
    if (soon.current) {
      flush();
      return;
    }
    if (words === (told.current ?? begun.current ?? "")) return;
    due.current = true;
    if (timer.current !== undefined) return;
    if (changed) flush();
    else wait();
  }, [words, known, flush, wait]);
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      flush();
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [flush]);
  const take = useRef(elsewhere?.take);
  useLayoutEffect(() => {
    take.current = elsewhere?.take;
  });
  const heard = elsewhere?.heard;
  useLayoutEffect(() => {
    // `text` is the draft now, by who wrote it knowing what main had.
    wentOn.current = (text) => {
      if (told.current === undefined) {
        early.current = text;
        return;
      }
      if (text === told.current) return;
      const here = latest.current;
      // Said before main heard the last report, it does not have that either.
      const known = saving.current === 0 && here === told.current;
      if (known && take.current?.(text) === true) {
        told.current = text;
        return;
      }
      if (text === "" || here.includes(text)) return;
      soon.current = true;
      if (known || take.current?.(draftOf([text, here])) !== true)
        begins.current?.bring(text);
    };
  });
  useEffect(
    () =>
      heard?.((text) => {
        wentOn.current(text);
      }),
    [heard],
  );
  const flushNext = useCallback(() => {
    soon.current = true;
  }, []);
  const over = useCallback(() => {
    latest.current = "";
    tell("");
  }, [tell]);
  const left = useCallback(
    (rest: string): DraftLeft =>
      told.current === undefined && begins.current !== undefined
        ? { words: rest, field: field.name }
        : { words: rest },
    [field],
  );
  return { flush, flushNext, over, left };
}

/** Where main has one draft: how it is read, and told. */
export interface DraftPlace {
  /** Whose it is in the page's book. */
  readonly of: WrittenIn;
  readonly get: () => Promise<string>;
  readonly begin: Beginning["begin"];
  readonly save: (words: string) => Promise<unknown>;
  readonly heard: Elsewhere["heard"];
}

/** Where main has the draft of a field no conversation is around. */
export function draftPlaceOf(of: DraftFor): DraftPlace {
  const key = draftKey(of);
  return {
    of,
    get: () => shellBridge().getDraft(of),
    begin: (field, words) => shellBridge().beginDraft(of, field, words),
    save: (words) => shellBridge().saveDraft(of, words),
    heard: (listener) =>
      shellBridge().onDraftElsewhere((went) => {
        if (draftKey(went.of) === key) listener(went.words);
      }),
  };
}

/**
 * A field whose words are read from main as it is drawn, and told to it from
 * then on. `bring` puts what main kept in the field: ahead of what was typed
 * before it came, or `instead` of what is there (`Elsewhere`). The rest is `useDraftReport`'s.
 */
export function useKeptDraft(
  place: DraftPlace,
  words: string,
  bring: (kept: string, instead: boolean) => void,
  failed: (error: unknown) => void,
): ReturnType<typeof useDraftReport> {
  const [known, setKnown] = useState<string | undefined>(undefined);
  const latest = useRef({ place, failed });
  useLayoutEffect(() => {
    latest.current = { place, failed };
  });
  // Once: read again, the words would come ahead of themselves.
  useEffect(
    () =>
      whileAsked(latest.current.place.get(), setKnown, {
        say: (error) => {
          latest.current.failed(error);
        },
      }),
    [],
  );
  return useDraftReport(
    place.of,
    words,
    known,
    place.save,
    failed,
    {
      heard: place.heard,
      take: (text) => {
        bring(text, true);
        return true;
      },
    },
    { begin: place.begin, bring: (kept) => bring(kept, false) },
  );
}
