/**
 * A value handed down a page the way a context is, without what a context
 * costs when it changes often over a large tree.
 *
 * When a context's value changes, React looks through everything under the
 * provider for whoever reads it — every fiber of a long transcript, on every
 * app snapshot and every frame of a streaming conversation, which was a large
 * part of a conversation's frames (docs/decisions/processes.md, record 3).
 * Here the context holds a store that is the same object for the provider's
 * life. The provider puts each new value in it as it draws, so what draws in
 * the same pass reads that value; once it is committed the store tells its
 * readers, and React draws again only those whose reading of it changed.
 */

import { Listeners } from "../../model/listeners";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type Context,
  type ReactNode,
} from "react";

/** Where a published value is read, and how its changes are heard. */
export interface PublishedSource<T> {
  readonly get: () => T;
  readonly subscribe: (heard: () => void) => () => void;
}

export class ValueStore<T> implements PublishedSource<T> {
  #value: T;
  readonly #listeners = new Listeners<() => void>();

  constructor(value: T) {
    this.#value = value;
  }

  readonly get = (): T => this.#value;

  /** The value being drawn: read by what draws after it in the same pass. */
  set(value: T): void {
    this.#value = value;
  }

  /** The value is committed: every reader compares what it reads. */
  publish(): void {
    this.#listeners.tell();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    return this.#listeners.add(listener);
  };
}

/** The store for `value`, kept for the caller's life and published on each commit. */
export function usePublishedStore<T>(value: T): ValueStore<T> {
  const [store] = useState(() => new ValueStore(value));
  store.set(value);
  useLayoutEffect(() => store.publish(), [store, value]);
  return store;
}

const NO_SUBSCRIPTION = () => () => undefined;

export interface PublishedContext<T> {
  /** What it is read from: a provider's own store, or a source made elsewhere. */
  readonly Context: Context<PublishedSource<T> | undefined>;
  readonly Provider: (props: {
    readonly value: T;
    readonly children: ReactNode;
  }) => ReactNode;
  /** The value, or `undefined` outside a provider. */
  readonly useValue: () => T | undefined;
  /**
   * One part of the value: its reader draws again only when that part
   * changes, not on every new value (each app snapshot). Outside a
   * provider it throws.
   */
  readonly usePart: <K extends keyof T>(key: K) => T[K];
  /**
   * `usePart`, or `undefined` outside a provider: for what is drawn both
   * under one and alone (words that name a task, in a test).
   */
  readonly usePartIfAny: <K extends keyof T>(key: K) => T[K] | undefined;
}

export function createPublishedContext<T>(): PublishedContext<T> {
  const Context = createContext<PublishedSource<T> | undefined>(undefined);
  const none = () => undefined;
  function Provider({
    value,
    children,
  }: {
    readonly value: T;
    readonly children: ReactNode;
  }) {
    const store = usePublishedStore(value);
    return <Context.Provider value={store}>{children}</Context.Provider>;
  }
  function useValue(): T | undefined {
    const store = useContext(Context);
    return useSyncExternalStore(
      store?.subscribe ?? NO_SUBSCRIPTION,
      store?.get ?? none,
    );
  }
  function usePart<K extends keyof T>(key: K): T[K] {
    const store = useContext(Context);
    if (!store) throw new Error("usePart must be used inside its provider");
    return useSyncExternalStore(store.subscribe, () => store.get()[key]);
  }
  function usePartIfAny<K extends keyof T>(key: K): T[K] | undefined {
    const store = useContext(Context);
    return useSyncExternalStore(
      store?.subscribe ?? NO_SUBSCRIPTION,
      () => store?.get()[key],
    );
  }
  return { Context, Provider, useValue, usePart, usePartIfAny };
}
