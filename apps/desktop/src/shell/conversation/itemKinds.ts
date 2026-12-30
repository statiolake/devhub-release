/**
 * Drawing asks nothing itself: the hook asks after it has drawn, and the answer
 * draws the link again.
 *
 * `unknown` (DevHub is not signed in to GitHub, or GitHub refused) is asked
 * about again only after `KIND_ASK_AGAIN_MS`, when a link of that number is
 * drawn again.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
  useMemo,
} from "react";
import type { ItemKindWire } from "../../ipc/links";
import { type IssueReference, itemId } from "../../model/github";
import { AskedInBatches } from "./askedInBatches";

export const KIND_ASK_AGAIN_MS = 60_000;

const BATCH = 100;

export class ItemKinds {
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
    return this.#kinds.known(itemId(item))?.answer;
  }

  want(item: IssueReference): void {
    const key = itemId(item);
    const known = this.#kinds.known(key);
    if (
      known !== undefined &&
      (known.answer !== "unknown" || this.now() - known.at < KIND_ASK_AGAIN_MS)
    )
      return;
    this.#kinds.ask(key, item);
  }

  subscribe(item: IssueReference, listener: () => void): () => void {
    return this.#kinds.subscribe(itemId(item), listener);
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
  const asked = useMemo(
    () =>
      kinds === undefined ||
      owner === undefined ||
      repository === undefined ||
      number === undefined
        ? undefined
        : { kinds, item: { owner, repository, number } },
    [kinds, owner, repository, number],
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      asked === undefined
        ? noSubscribe()
        : asked.kinds.subscribe(asked.item, listener),
    [asked],
  );
  const kind = useSyncExternalStore(subscribe, () =>
    asked?.kinds.kind(asked.item),
  );
  useEffect(() => {
    if (kind === undefined || kind === "unknown") asked?.kinds.want(asked.item);
  }, [asked, kind]);
  return kind;
}
