/**
 * The transcript's top-level entries, drawn in chunks of `CHUNK_SIZE`.
 *
 * The whole transcript stays in the document — find, a drag selection, a copy
 * and the browser's scroll anchoring all need every word of it there
 * (`ConversationSurface`) — but not as one flat list. With a few thousand
 * entries in one parent, every entry added cost 25–45 ms of style and layout:
 * Blink restyles all of a parent's children when one is inserted among them
 * under the transcript's sibling rules (`.conversation-entry +
 * .conversation-entry`, the spacing), and React went through every entry of
 * the list each frame. In chunks, an entry is added at the end of the last
 * chunk, where there is nothing after it to restyle, the transcript itself
 * holds a few dozen chunks, and React compares a chunk's entries and skips
 * every chunk whose entries are the ones it drew (docs/decisions/processes.md,
 * record 3). The chunks are in a container of their own, so a new chunk is
 * added at its end too, never before the transcript's last lines (the
 * activity line, what is being sent): a chunk inserted before them restyled
 * every chunk.
 *
 * A chunk keeps its entries: it is named by the entry it starts with, and
 * the entries that start chunks are remembered from one draw to the next, so
 * an entry is never moved from one chunk to another (which would draw it
 * anew, its folds closed) — an entry inserted inside a chunk makes that chunk
 * longer. Only the last chunk is cut at `CHUNK_SIZE`, and what comes before
 * the first one: a phone is sent the end of a conversation before the rest
 * of it (`src/web/conversations.ts`).
 *
 * Spacing between entries is by their kinds and the kind before them
 * (`transcript.css`); across a chunk's edge the kind before is the chunk's
 * `data-after`.
 *
 * What the view opens on is drawn first, and the rest behind it
 * (`chunkFilling.ts`, `docs/decisions/long-conversations.md`). Every chunk
 * is in the document from the first frame, an unfilled one keeping its room
 * (`data-unfilled`), so the scroll is as long as it will be and filling a
 * chunk out of view moves nothing. Nothing is filled before the conversation
 * is first shown, and nothing while it is hidden. Where the view comes to an
 * unfilled chunk, the chunk says what it waits for (`Waiting`). A chunk is
 * filled once its answers' Markdown trees are made: they are asked for ahead
 * of it, a slice at a time, so an answer is drawn formatted and not as its
 * source first, which has another height and would move what is read below it.
 * Until the last one is filled, find says it is still counting
 * (`transcriptSearch.ts`); a jump to an entry has its chunk filled first
 * (`drawEntry`), and so has a copy the ones its selection runs across, for as
 * long as a copy can wait (`copyAcross.ts`).
 */

import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type {
  EntryId,
  Transcript,
  TranscriptEntry,
} from "../../model/conversation";
import { entryTree, NO_ENTRIES, type EntryTree } from "./entryTree";
import {
  CHUNK_CLASS,
  CHUNKS_CLASS,
  SKIPPED_EVENT,
  DRAW_EVENT,
  type DrawRequest,
  UNFILLED,
} from "./chunkElements";
import { ChunkFilling, fillingTurn } from "./chunkFilling";
import { useConversationActions } from "./ConversationContext";
import { copyAcross } from "./copyAcross";
import { nextTask } from "./nextTask";
import { EntryTreeContext, EntryView, isDrawn } from "./EntryView";
import { markdownUnder } from "./AssistantView";
import { askTrees, useRenderService } from "./render/useRendered";
import { waitAfterMs } from "../motion";
import { Waiting } from "../components/shell/SurfaceState";
import { READING_CONVERSATION } from "./activity";
import { settledWithin } from "./within";

/** How many top-level entries a chunk is cut at. */
export const CHUNK_SIZE = 50;

export interface EntryChunk {
  /** The entry it started with: its key. */
  readonly key: EntryId;
  readonly entries: readonly TranscriptEntry[];
  /** The kind of the last entry drawn before it, if any. */
  readonly after: TranscriptEntry["kind"] | undefined;
}

function sameEntries(
  a: readonly TranscriptEntry[],
  b: readonly TranscriptEntry[],
): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * `entries` in chunks: a new chunk at every entry in `starts` and, before
 * the first and past the last of those, wherever one reaches `CHUNK_SIZE`.
 * `starts` is updated to the entries that start the chunks now; a chunk the
 * same as one in `previous` is that one, so it compares equal by identity.
 */
export function chunkEntries(
  entries: readonly TranscriptEntry[],
  starts: Set<EntryId>,
  previous: readonly EntryChunk[],
): EntryChunk[] {
  // Between the remembered starts, the chunks are cut only where they
  // started.
  const cuts = entries.flatMap(({ id }, index) =>
    starts.has(id) ? index : [],
  );
  const firstStart = cuts[0] ?? 0;
  const lastStart = cuts[cuts.length - 1] ?? -1;
  const kept = new Map(previous.map((chunk) => [chunk.key, chunk]));
  const chunks: EntryChunk[] = [];
  const nextStarts = new Set<EntryId>();
  let current: TranscriptEntry[] | undefined;
  let after: TranscriptEntry["kind"] | undefined;
  let lastDrawn: TranscriptEntry["kind"] | undefined;
  const close = () => {
    if (current === undefined) return;
    const key = current[0]!.id;
    const before = kept.get(key);
    chunks.push(
      before !== undefined &&
        before.after === after &&
        sameEntries(before.entries, current)
        ? before
        : { key, entries: current, after },
    );
  };
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (
      current === undefined ||
      starts.has(entry.id) ||
      ((index < firstStart || index > lastStart) &&
        current.length >= CHUNK_SIZE)
    ) {
      close();
      current = [];
      after = lastDrawn;
      nextStarts.add(entry.id);
    }
    current.push(entry);
    if (isDrawn(entry)) lastDrawn = entry.kind;
  }
  close();
  starts.clear();
  for (const id of nextStarts) starts.add(id);
  return chunks;
}

/**
 * The attribute of a chunk in the layout that fills it. The browser chooses
 * what it holds still just before that layout, when the chunk is no longer
 * `UNFILLED` but none of its entries has a place yet: it would hold the
 * chunk's top, and what is read below would move by however much taller or
 * shorter the chunk turned out (`transcript.css`).
 */
const FILLED_NOW = "data-filled-now";

const ChunkView = memo(function ChunkView({
  chunk,
  filled,
  near,
}: {
  readonly chunk: EntryChunk;
  readonly filled: boolean;
  /** The view is near it: unfilled, it is a wait. */
  readonly near: boolean;
}) {
  const element = useRef<HTMLDivElement>(null);
  const wasFilled = useRef(filled);
  useLayoutEffect(() => {
    if (!filled || wasFilled.current) return;
    wasFilled.current = true;
    const { current: chunk } = element;
    chunk!.setAttribute(FILLED_NOW, "");
    requestAnimationFrame(() =>
      nextTask(() => chunk!.removeAttribute(FILLED_NOW)),
    );
  }, [filled]);
  return (
    <div
      ref={element}
      className={CHUNK_CLASS}
      data-after={chunk.after}
      {...{
        [UNFILLED]: filled
          ? undefined
          : (chunk.entries.find(isDrawn)?.id ?? chunk.key),
      }}
    >
      {filled ? (
        chunk.entries.map((entry) => (
          <EntryView key={entry.id} entry={entry} depth={0} />
        ))
      ) : near ? (
        <Waiting label={READING_CONVERSATION} />
      ) : null}
    </div>
  );
});

/**
 * How long a chunk waits for its answers' trees, but for what the view opens
 * on or jumps to: that waits `--wait-after`, then its source is drawn until
 * they are there, for nothing else is what was asked for. Elsewhere the
 * source would move what is read below it, so only an answer that never comes
 * ends this wait: it hides nothing for ever.
 */
const TREES_WITHIN_MS = 5_000;

/**
 * How tall a chunk of `CHUNK_SIZE` entries is, going by those of `chunks`
 * whose entries are in the document, drawn in `container`; nothing when they
 * are not laid out.
 */
function chunkHeight(
  container: Element,
  chunks: readonly EntryChunk[],
): number | undefined {
  let height = 0;
  let count = 0;
  for (const [index, { entries }] of chunks.entries()) {
    const chunk = container.children[index]!;
    if (chunk.hasAttribute(UNFILLED)) continue;
    const { children } = chunk;
    const first = children[0] as HTMLElement | undefined;
    if (first === undefined) continue;
    const last = children[children.length - 1] as HTMLElement;
    height += last.offsetTop + last.offsetHeight - first.offsetTop;
    count += entries.length;
  }
  return height === 0 ? undefined : (height / count) * CHUNK_SIZE;
}

/** The answers in `chunks`, as their trees are asked for. */
function answersIn(
  chunks: readonly EntryChunk[],
  children: EntryTree["children"],
): string[] {
  return chunks.flatMap((chunk) =>
    chunk.entries.flatMap((entry) => markdownUnder(entry, children)),
  );
}

/**
 * The answers a conversation holding `transcript` opens on (at `openAt`, or
 * at its end), the last first: what its first draw waits for.
 */
export function openingAnswers(
  transcript: Transcript,
  openAt: string | undefined,
): readonly string[] {
  const { children } = entryTree(transcript, undefined);
  const filling = new ChunkFilling<EntryChunk>();
  filling.draw(chunkEntries(children.get(null) ?? NO_ENTRIES, new Set(), []));
  return answersIn(filling.next(openAt).chunks, children).reverse();
}

/** The top-level entries, chunked; stable chunks are not drawn again. */
export function ChunkedEntries({
  entries,
  read = true,
  hidden,
  openAt,
}: {
  readonly entries: readonly TranscriptEntry[];
  /** Its past has been read: with no entries, there are none. */
  readonly read?: boolean;
  /** Not on view: nothing is filled until it is. */
  readonly hidden: boolean;
  /** The entry the view opens on, when it is not the end (`useFollowScroll`). */
  readonly openAt: string | undefined;
}) {
  const starts = useRef(new Set<EntryId>());
  const drawn = useRef<readonly EntryChunk[]>([]);
  const last = useRef<
    | {
        readonly entries: readonly TranscriptEntry[];
        readonly chunks: readonly EntryChunk[];
      }
    | undefined
  >(undefined);
  const [filling] = useState(() => new ChunkFilling<EntryChunk>());
  const [slices, redraw] = useReducer((count: number) => count + 1, 0);
  if (last.current?.entries !== entries) {
    const chunks = chunkEntries(entries, starts.current, drawn.current);
    drawn.current = chunks;
    last.current = { entries, chunks };
    filling.draw(chunks);
  }
  const { chunks } = last.current;
  if (read && !hidden) filling.begin();

  const service = useRenderService();
  const tree = useContext(EntryTreeContext);
  /** The chunks' answers' trees, asked for; nothing to wait for when all are made. */
  const treesOf = (wanted: readonly EntryChunk[]) =>
    askTrees(service, answersIn(wanted, tree?.get().children ?? new Map()));
  // Shown with its trees made (seen before, or no answer in it): complete in
  // the frame it is shown in.
  if (!hidden && filling.opening) {
    const { chunks: first } = filling.next(openAt);
    if (treesOf(first) === undefined) filling.fill(first);
  }

  // Read by the filling, which outlives the draw that started it.
  const now = useRef({ treesOf, openAt });
  now.current = { treesOf, openAt };
  const more = !hidden && !filling.done;
  useEffect(() => {
    if (!more) return;
    let stopped = false;
    const slice = async () => {
      const { opening } = filling;
      const next = filling.next(now.current.openAt);
      const trees = now.current.treesOf(next.chunks);
      if (trees !== undefined)
        await settledWithin(trees, opening ? waitAfterMs() : TREES_WITHIN_MS);
      if (!next.looked) await fillingTurn();
      if (stopped) return;
      // What it opens on may have grown while its trees were made.
      filling.fill((opening ? filling.next(now.current.openAt) : next).chunks);
      redraw();
    };
    void slice();
    return () => {
      stopped = true;
    };
  }, [more, slices, filling]);

  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = container.current!;
    // The browser's own word that a chunk is near the view, or no longer.
    const seen = (event: Event) => {
      const target = event.target as Element;
      if (!target.hasAttribute(UNFILLED)) return;
      const chunk = drawn.current[[...element.children].indexOf(target)]!;
      const { skipped } = event as ContentVisibilityAutoStateChangeEvent;
      filling.see(chunk.key, !skipped);
      // It goes before the slice being made ready, and is a wait until then.
      if (!skipped) redraw();
    };
    const draw = (event: Event) => {
      const { detail } = event as CustomEvent<DrawRequest>;
      const chunk = detail.entries
        .map((entry) => filling.unfilledWith(entry))
        .find((each) => each !== undefined);
      if (chunk === undefined) return;
      // Asked for before the view has opened (a pane folded): with what it
      // opens on, which it is not opened on again.
      const chunks = filling.opening
        ? [...filling.next(now.current.openAt).chunks, chunk]
        : [chunk];
      const trees = now.current.treesOf(chunks) ?? Promise.resolve();
      detail.drawn = settledWithin(trees, waitAfterMs()).then(() => {
        filling.fill(chunks);
        flushSync(redraw);
      });
    };
    element.addEventListener(SKIPPED_EVENT, seen, { capture: true });
    element.addEventListener(DRAW_EVENT, draw);
    return () => {
      element.removeEventListener(SKIPPED_EVENT, seen, { capture: true });
      element.removeEventListener(DRAW_EVENT, draw);
    };
  }, [filling]);

  // A chunk never laid out is taken to be as tall as those the view opened
  // on, entry for entry, so the scroll bar says how long the transcript is.
  // Once, as they are drawn: later it would move the bar under the person.
  const opened = !filling.opening;
  useLayoutEffect(() => {
    const element = container.current!;
    const height = opened ? chunkHeight(element, drawn.current) : undefined;
    if (height !== undefined)
      element.style.setProperty("--unseen-chunk", `${Math.round(height)}px`);
  }, [opened]);

  const { reportFailure, writeClipboardRich } = useConversationActions();
  useEffect(() => {
    if (hidden) return;
    return copyAcross({
      element: container.current!,
      unfilled: (range) =>
        [...container.current!.children]
          .flatMap((element, index) =>
            element.hasAttribute(UNFILLED) && range.intersectsNode(element)
              ? [drawn.current[index]!]
              : [],
          )
          .reverse()
          .map((chunk) => ({
            trees: () => now.current.treesOf([chunk]),
            fill: () => {
              filling.fill([chunk]);
              flushSync(redraw);
            },
          })),
      write: writeClipboardRich,
      report: reportFailure,
    });
  }, [hidden, filling, writeClipboardRich, reportFailure]);

  return (
    <div
      className={CHUNKS_CLASS}
      data-opening={filling.opening || undefined}
      ref={container}
    >
      {chunks.map((chunk) => (
        <ChunkView
          key={chunk.key}
          chunk={chunk}
          filled={filling.has(chunk)}
          near={filling.sees(chunk)}
        />
      ))}
    </div>
  );
}
