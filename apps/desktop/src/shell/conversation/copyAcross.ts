/**
 * A copy of a selection that runs across parts of a transcript not in the
 * document yet, or answers not formatted yet (`entryChunks.tsx`).
 *
 * What is copied is what is drawn, so those parts are drawn first, formatted,
 * from the end up, for as long as a wait goes unsaid (`--wait-after`): then
 * what is there is copied, and what it lacks is said. Never an answer's
 * Markdown source in the middle of formatted ones without a word.
 *
 * With every tree at hand the parts are drawn before the browser copies, and
 * its own copy goes on. Otherwise that copy is stopped, and one of the page's
 * own begins at the same press, given what is selected once it is drawn: a
 * phone's browser takes no copy that begins later.
 */

import { wordsSelected } from "../selection";
import { COPY_FAILED } from "../../model/noticeWords";
import type { CopyMaking, RichClipboard } from "../../ipc/clipboard";
import { waitAfterMs } from "../motion";
import type { AppError } from "../../model/appError";
import { operationFailed } from "../failure";
import { richHtmlOf } from "./MarkdownPreview";
import { settledWithin } from "./within";

const COPY_LATER = "数秒待ってから、もう一度コピーしてください。";

/** A part of a transcript that is not in the document yet. */
interface Part {
  /** Asks for its answers' trees: nothing to wait for when all are made. */
  readonly trees: () => Promise<unknown> | undefined;
  /** Puts it in the document. */
  readonly fill: () => void;
}

/** A transcript whose parts come one after another. */
interface Filled {
  readonly element: Element;
  /** Its parts not there yet that `range` runs across, the last first. */
  readonly unfilled: (range: Range) => readonly Part[];
  /** Puts it on the clipboard once it is made (`writeClipboardRich`). */
  readonly write: (content: CopyMaking<RichClipboard>) => Promise<void>;
  /** Says what a copy lacks. */
  readonly report: (failure: unknown) => void;
}

/** How many parts' trees are asked for at a time: the next one's are being made as one is drawn. */
const AHEAD = 2;

const transcripts = new Set<Filled>();
/** The copy waiting for its parts, by a mark of its own: a later one takes its place. */
let waiting: symbol | undefined;

/**
 * Has copies that run across `transcript`, on view, wait for its parts; the
 * function returned ends it. Every conversation is in the one document: what
 * is not on view is in no copy, though a selection of everything runs across
 * it.
 */
export function copyAcross(transcript: Filled): () => void {
  if (transcripts.size === 0)
    document.addEventListener("copy", copying, { capture: true });
  transcripts.add(transcript);
  return () => {
    transcripts.delete(transcript);
    if (transcripts.size === 0)
      document.removeEventListener("copy", copying, { capture: true });
  };
}

function copying(event: Event): void {
  waiting = undefined;
  const range = selected();
  if (range === undefined) return;
  const copy = copyOf(range);
  if (copy === undefined) return;
  const { first, lacks } = copy;
  const until = performance.now() + waitAfterMs();
  fill(lacks, until);
  const left = lacks();
  if (!anything(left)) return;
  if (performance.now() >= until) return first.report(lacking(left));
  event.preventDefault();
  event.stopPropagation();
  copyLater(lacks, range, until, first);
}

/** Whether anything is selected. */
export function hasSelection(): boolean {
  return selected() !== undefined;
}

/** Copies what is selected, for a menu's press, which is no copy of the browser's. */
export function copySelected(): void {
  const range = selected();
  const copy = range && copyOf(range);
  if (range === undefined || copy === undefined) return;
  copyLater(copy.lacks, range, performance.now() + waitAfterMs(), copy.first);
}

/** The transcripts `range` runs across: the first, which writes the copy, and what a copy made now would not have of them. */
function copyOf(
  range: Range,
): { readonly first: Filled; readonly lacks: () => Lacks } | undefined {
  const across = [...transcripts].filter(({ element }) =>
    range.intersectsNode(element),
  );
  const [first] = across;
  if (first === undefined) return undefined;
  return {
    first,
    // Read each time: the parts are being put in behind the view as well.
    lacks: () => ({
      parts: across.flatMap((transcript) => transcript.unfilled(range)),
      unformatted: anySource(across, range),
    }),
  };
}

/** What is selected, the browser's own live range of it; nothing when nothing is. */
function selected(): Range | undefined {
  return wordsSelected() ? document.getSelection()!.getRangeAt(0) : undefined;
}

/** What a copy made now would not have as it is to be read. */
interface Lacks {
  /** The parts not in the document, the last first. */
  readonly parts: readonly Part[];
  /** Whether an answer in it is drawn as its source. */
  readonly unformatted: boolean;
}

function anything({ parts, unformatted }: Lacks): boolean {
  return parts.length > 0 || unformatted;
}

/** Fills the parts in order up to one whose trees are not made, or until `until`. */
function fill(lacks: () => Lacks, until: number): void {
  while (performance.now() < until) {
    const [part] = lacks().parts;
    if (part === undefined || part.trees() !== undefined) return;
    part.fill();
  }
}

/** Whether an answer of `across` in `range` is drawn as its source. */
function anySource(across: readonly Filled[], range: Range): boolean {
  return across.some(({ element }) =>
    [...element.querySelectorAll(".conversation-markdown-source")].some(
      (source) => range.intersectsNode(source),
    ),
  );
}

/** Begins a copy of `range` now, and makes it once what it lacks is drawn. */
function copyLater(
  lacks: () => Lacks,
  range: Range,
  until: number,
  { write, report }: Filled,
): void {
  const mine = Symbol();
  waiting = mine;
  let left: Lacks | undefined;
  /** What is said of it not being made: nothing when a later one is. */
  let refused: ((error: unknown) => AppError) | undefined = (cause) =>
    operationFailed(
      COPY_FAILED,
      `会話の読み込みを待ってからのコピーを、クリップボードが受け付けませんでした。${COPY_LATER}`,
      { cause },
    );
  const make = async (): Promise<RichClipboard> => {
    while (performance.now() < until) {
      const still = lacks();
      if (!anything(still)) break;
      const [trees] = still.parts.slice(0, AHEAD).map((part) => part.trees());
      // A frame for the rest: an answer in the document is drawn again once
      // its tree is made.
      await settledWithin(trees ?? frame(), until - performance.now());
      if (waiting !== mine) {
        refused = undefined;
        throw new Error("a later copy took its place");
      }
      fill(lacks, until);
    }
    waiting = undefined;
    const now = selected();
    if (now === undefined || !sameRange(now, range)) {
      refused = () =>
        operationFailed(
          "コピーしませんでした",
          "会話の読み込みを待つ間に、選択範囲が変わりました。選択してから、もう一度コピーしてください。",
        );
      throw new Error("the selection changed");
    }
    left = lacks();
    return contentOf(range);
  };
  write(make()).then(
    () => {
      if (left !== undefined && anything(left)) report(lacking(left));
    },
    (error: unknown) => {
      if (refused !== undefined) report(refused(error));
    },
  );
}

/** What is selected, as the browser's own copy has it: the words that are drawn, and them as HTML. */
function contentOf(range: Range): RichClipboard {
  const drawn = document.createElement("div");
  drawn.append(range.cloneContents());
  for (const unseen of drawn.querySelectorAll(
    ".mac-wait, [hidden], details:not([open]) > :not(summary)",
  ))
    unseen.remove();
  return {
    text: document.getSelection()!.toString(),
    html: richHtmlOf(drawn),
  };
}

function frame(): Promise<unknown> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

function sameRange(a: Range, b: Range): boolean {
  return (
    a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
    a.compareBoundaryPoints(Range.END_TO_END, b) === 0
  );
}

/** What is said of a copy that was made with `lacks` missing. */
function lacking({ parts, unformatted }: Lacks): AppError {
  const details = [
    ...(parts.length > 0
      ? ["会話の読み込みが終わっていない部分は含まれていません。"]
      : []),
    ...(unformatted
      ? ["整形が終わっていない回答は、Markdown のまま含まれています。"]
      : []),
  ];
  return operationFailed(
    parts.length > 0
      ? "選択範囲の一部だけをコピーしました"
      : "整形が終わっていない回答をコピーしました",
    `${details.join("")}${COPY_LATER}`,
  );
}
