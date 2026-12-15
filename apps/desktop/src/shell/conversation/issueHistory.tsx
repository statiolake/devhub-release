/**
 * What a conversation's entries said of Issues and pull requests before each
 * entry: the evidence a bare `#12` in the entry is read by
 * (`model/issueReferences.ts`).
 *
 * Folded over the entries in the transcript's order, every string of an
 * entry in the order the entry holds them. An entry that did not change is
 * not read again, and the evidence before it stays the same object while
 * the entries before it are the same, so a new delta draws no link again
 * but the last entry's own.
 */

import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { EntryId, TranscriptEntry } from "../../model/conversation";
import {
  issueMentions,
  readIssueMentions,
  type IssueContext,
  type IssueEvidence,
  type IssueMention,
} from "../../model/issueReferences";
import { IssueEvidenceProvider } from "./issueLinks";

/** Every string an entry holds, in its own order. */
function stringsOf(value: unknown, into: string[]): void {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const one of value) stringsOf(one, into);
  else if (typeof value === "object" && value !== null)
    for (const one of Object.values(value)) stringsOf(one, into);
}

const mentionsByEntry = new WeakMap<TranscriptEntry, readonly IssueMention[]>();

function mentionsOf(entry: TranscriptEntry): readonly IssueMention[] {
  let mentions = mentionsByEntry.get(entry);
  if (mentions === undefined) {
    const strings: string[] = [];
    // Its id and its parent's name entries, not Issues.
    const {
      id: _id,
      parent: _parent,
      ...said
    } = entry as TranscriptEntry & {
      parent?: unknown;
    };
    stringsOf(said, strings);
    mentions = strings.flatMap((text) => issueMentions(text));
    mentionsByEntry.set(entry, mentions);
  }
  return mentions;
}

interface Step {
  readonly entry: TranscriptEntry;
  readonly before: IssueEvidence;
  readonly after: IssueEvidence;
}

/** The evidence before each entry, kept as the transcript grows. */
export class IssueHistory {
  #context: IssueContext | undefined;
  #steps: Step[] = [];
  #before = new Map<EntryId, IssueEvidence>();
  #published = new Map<EntryId, IssueEvidence>();
  readonly #listeners = new Map<EntryId, Set<() => void>>();

  /** Read `entries` against `context`, reusing what did not change. */
  set(entries: readonly TranscriptEntry[], context: IssueContext): void {
    const steps: Step[] = [];
    let same = this.#context === context;
    let evidence: IssueEvidence = undefined;
    for (const [index, entry] of entries.entries()) {
      const had = same ? this.#steps[index] : undefined;
      if (had?.entry === entry) {
        steps.push(had);
        evidence = had.after;
        continue;
      }
      same = false;
      const mentions = mentionsOf(entry);
      const after =
        mentions.length === 0
          ? evidence
          : readIssueMentions(mentions, context, evidence).evidence;
      steps.push({ entry, before: evidence, after });
      evidence = after;
    }
    this.#context = context;
    this.#steps = steps;
    this.#before = new Map(steps.map((step) => [step.entry.id, step.before]));
  }

  /** The reading is committed: the entries whose evidence changed draw again. */
  publish(): void {
    const before = this.#published;
    this.#published = this.#before;
    for (const [id, readers] of this.#listeners)
      if (before.get(id) !== this.#published.get(id))
        for (const listener of [...readers]) listener();
  }

  readonly before = (id: EntryId): IssueEvidence => this.#published.get(id);

  subscribe(id: EntryId, listener: () => void): () => void {
    let readers = this.#listeners.get(id);
    if (readers === undefined) {
      readers = new Set();
      this.#listeners.set(id, readers);
    }
    readers.add(listener);
    return () => {
      readers.delete(listener);
      if (readers.size === 0) this.#listeners.delete(id);
    };
  }
}

const IssueHistoryContext = createContext<IssueHistory | undefined>(undefined);

export const IssueHistoryProvider = IssueHistoryContext.Provider;

/** The conversation's history, read again with each transcript. */
export function useIssueHistory(
  entries: readonly TranscriptEntry[],
  context: IssueContext,
): IssueHistory {
  const [history] = useState(() => {
    const first = new IssueHistory();
    first.set(entries, context);
    first.publish();
    return first;
  });
  useLayoutEffect(() => {
    history.set(entries, context);
    history.publish();
  }, [history, entries, context]);
  return history;
}

/** An entry's drawing, given what the entries before it said. */
export function EntryIssueEvidence({
  id,
  children,
}: {
  readonly id: EntryId;
  readonly children: ReactNode;
}) {
  const history = useContext(IssueHistoryContext);
  const before = useSyncExternalStore(
    (listener) => history?.subscribe(id, listener) ?? (() => undefined),
    () => history?.before(id),
  );
  return (
    <IssueEvidenceProvider value={before}>{children}</IssueEvidenceProvider>
  );
}
