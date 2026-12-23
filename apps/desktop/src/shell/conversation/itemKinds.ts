/**
 * Which of GitHub's two numbered things a reference is — a pull request or an
 * Issue — for the references the page draws as links (`issueLinks.tsx`), so
 * a link says, and opens, the one it is.
 *
 * GitHub numbers both in one sequence, so `#12` alone cannot say; main reads
 * it (`readItemKinds`: GitHub's `issues/12`, REST). One `ItemKinds` per
 * document asks, batches and remembers: every reference drawn in a tick is
 * asked about in one request, and an answer is kept for as long as the
 * document is open — a number is a pull request or an Issue for good. Until
 * main has answered, a link is drawn with no mark and opens `/issues/12`,
 * which GitHub sends on to the pull request when 12 is one; the mark comes
 * when the answer does. Drawing asks nothing itself: the hook asks after it
 * has drawn, and the answer draws the link again.
 *
 * `unknown` (DevHub is not signed in to GitHub) and a refusal (said, once
 * for its batch, through `reportFailure`) are asked about again only after
 * `KIND_ASK_AGAIN_MS`, when a link of that number is drawn again.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
} from "react";
import type { ItemKindWire } from "../../ipc/links";
import { type IssueReference, issueName } from "../../model/github";
import { AskedInBatches } from "./askedInBatches";

/** How long a kind not known is left before it is asked about again. */
export const KIND_ASK_AGAIN_MS = 60_000;

/** At most this many references in one request. */
const BATCH = 100;

function keyOf(item: IssueReference): string {
  return issueName(item).toLowerCase();
}

export class ItemKinds {
  /** A reference's key → what main said, and when (for `unknown`). */
  readonly #kinds: AskedInBatches<IssueReference, ItemKindWire>;

  constructor(
    resolve: (
      items: readonly IssueReference[],
    ) => Promise<readonly ItemKindWire[]>,
    reportFailure: (error: unknown) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.#kinds = new AskedInBatches<IssueReference, ItemKindWire>({
      resolve,
      batch: BATCH,
      unanswered: "unknown",
      what: "references the page",
      reportFailure,
      now,
    });
  }

  /** What `item` is, `undefined` until main has said. */
  kind(item: IssueReference): ItemKindWire | undefined {
    return this.#kinds.known(keyOf(item))?.answer;
  }

  /**
   * Ask about `item` in the next batch, unless it is known, being asked, or
   * not known since less than `KIND_ASK_AGAIN_MS` ago.
   */
  want(item: IssueReference): void {
    const key = keyOf(item);
    const known = this.#kinds.known(key);
    if (
      known !== undefined &&
      (known.answer !== "unknown" || this.now() - known.at < KIND_ASK_AGAIN_MS)
    )
      return;
    this.#kinds.ask(key, item);
  }

  /** `listener` is called when what `item` is may have changed. */
  subscribe(item: IssueReference, listener: () => void): () => void {
    return this.#kinds.subscribe(keyOf(item), listener);
  }
}

const ItemKindsContext = createContext<ItemKinds | undefined>(undefined);

/** The document's `ItemKinds`; with none (a test's page), no kind is asked. */
export const ItemKindsProvider = ItemKindsContext.Provider;

const noSubscribe = () => () => undefined;

/**
 * What `item` is, once main has said; asks, after drawing, if it has not.
 * `undefined` for no reference, and while not known.
 */
export function useItemKind(
  item: IssueReference | undefined,
): ItemKindWire | undefined {
  const kinds = useContext(ItemKindsContext);
  const owner = item?.owner;
  const repository = item?.repository;
  const number = item?.number;
  const subscribe = useCallback(
    (listener: () => void) =>
      kinds === undefined ||
      owner === undefined ||
      repository === undefined ||
      number === undefined
        ? noSubscribe()
        : kinds.subscribe({ owner, repository, number }, listener),
    [kinds, owner, repository, number],
  );
  const kind = useSyncExternalStore(subscribe, () =>
    kinds === undefined ||
    owner === undefined ||
    repository === undefined ||
    number === undefined
      ? undefined
      : kinds.kind({ owner, repository, number }),
  );
  useEffect(() => {
    if (
      kinds === undefined ||
      owner === undefined ||
      repository === undefined ||
      number === undefined
    )
      return;
    if (kind === undefined || kind === "unknown")
      kinds.want({ owner, repository, number });
  }, [kinds, owner, repository, number, kind]);
  return kind;
}
