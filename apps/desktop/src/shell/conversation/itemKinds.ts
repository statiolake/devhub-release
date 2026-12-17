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
 * `ASK_AGAIN_MS`, when a link of that number is drawn again.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
} from "react";
import type { ItemKindWire } from "../../ipc/contract";
import type { IssueReference } from "../../model/github";

/** How long a kind not known is left before it is asked about again. */
export const ASK_AGAIN_MS = 60_000;

/** At most this many references in one request. */
const BATCH = 100;

type Resolve = (
  items: readonly IssueReference[],
) => Promise<readonly ItemKindWire[]>;

function keyOf(item: IssueReference): string {
  return `${item.owner}/${item.repository}#${String(item.number)}`.toLowerCase();
}

export class ItemKinds {
  /** A reference's key → what main said, and when (for `unknown`). */
  readonly #known = new Map<
    string,
    { readonly kind: ItemKindWire; readonly at: number }
  >();
  readonly #queued = new Map<string, IssueReference>();
  readonly #asking = new Set<string>();
  readonly #listeners = new Map<string, Set<() => void>>();
  #scheduled = false;

  constructor(
    private readonly resolve: Resolve,
    private readonly reportFailure: (error: unknown) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** What `item` is, `undefined` until main has said. */
  kind(item: IssueReference): ItemKindWire | undefined {
    return this.#known.get(keyOf(item))?.kind;
  }

  /**
   * Ask about `item` in the next batch, unless it is known, being asked, or
   * not known since less than `ASK_AGAIN_MS` ago.
   */
  want(item: IssueReference): void {
    const key = keyOf(item);
    if (this.#asking.has(key)) return;
    const known = this.#known.get(key);
    if (
      known !== undefined &&
      (known.kind !== "unknown" || this.now() - known.at < ASK_AGAIN_MS)
    )
      return;
    this.#asking.add(key);
    this.#queued.set(key, item);
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => this.#flush());
  }

  /** `listener` is called when what `item` is may have changed. */
  subscribe(item: IssueReference, listener: () => void): () => void {
    const key = keyOf(item);
    let readers = this.#listeners.get(key);
    if (readers === undefined) {
      readers = new Set();
      this.#listeners.set(key, readers);
    }
    readers.add(listener);
    return () => {
      readers.delete(listener);
      if (readers.size === 0) this.#listeners.delete(key);
    };
  }

  #flush(): void {
    this.#scheduled = false;
    const entries = [...this.#queued];
    this.#queued.clear();
    for (let at = 0; at < entries.length; at += BATCH)
      void this.#answer(entries.slice(at, at + BATCH));
  }

  async #answer(
    entries: readonly (readonly [string, IssueReference])[],
  ): Promise<void> {
    let kinds: readonly ItemKindWire[];
    try {
      kinds = await this.resolve(entries.map(([, item]) => item));
      if (kinds.length !== entries.length)
        throw new Error(
          `main answered ${String(kinds.length)} of ${String(entries.length)} references the page asked about`,
        );
    } catch (error: unknown) {
      kinds = entries.map(() => "unknown");
      this.reportFailure(error);
    }
    const at = this.now();
    entries.forEach(([key], index) => {
      this.#asking.delete(key);
      const kind = kinds[index] ?? "unknown";
      const before = this.#known.get(key)?.kind;
      this.#known.set(key, { kind, at });
      if (before !== kind) this.#emit(key);
    });
  }

  #emit(key: string): void {
    const readers = this.#listeners.get(key);
    if (readers === undefined) return;
    for (const listener of [...readers]) listener();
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
