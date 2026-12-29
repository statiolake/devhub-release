/** What a listener is told. */
type SaidTo<Listener> = Listener extends (...said: infer Said) => unknown
  ? Said
  : never;

/**
 * Whoever wants to hear of one thing, and the telling of it.
 *
 * Each of those listening when the telling begins is told, unless it stopped
 * listening before its turn; one that begins meanwhile hears the next. One that
 * throws keeps nobody else from hearing: the first failure is thrown to the
 * teller once everybody has been told.
 *
 * What waits for one thing to come and is then let go (a gate's queue, a cut
 * to a request in flight, what runs once the app has drawn) is not this: its
 * set is a list of work to finish, emptied by its owner.
 */
export class Listeners<Listener> {
  readonly #all = new Set<{ readonly listener: Listener }>();

  /** Hear from now on; returns the way to stop. Added twice, it hears twice. */
  add(listener: Listener): () => void {
    const own = { listener };
    this.#all.add(own);
    return () => {
      this.#all.delete(own);
    };
  }

  get size(): number {
    return this.#all.size;
  }

  clear(): void {
    this.#all.clear();
  }

  /** Tell each what is said to it. */
  tell(...said: SaidTo<Listener>): void {
    this.each((listener) => {
      (listener as (...said: unknown[]) => unknown)(...said);
    });
  }

  /** `tell` for a teller that is never to fail by who listens: what each throws is given to `threw`. */
  tellAll(threw: (error: unknown) => void, ...said: SaidTo<Listener>): void {
    this.each((listener) => {
      try {
        (listener as (...said: unknown[]) => unknown)(...said);
      } catch (error: unknown) {
        threw(error);
      }
    });
  }

  /** Tell each in the caller's way: a listener of more than one thing, or not all of them. */
  each(tell: (listener: Listener) => void): void {
    let failure: { readonly error: unknown } | undefined;
    for (const own of [...this.#all]) {
      if (!this.#all.has(own)) continue;
      try {
        tell(own.listener);
      } catch (error: unknown) {
        failure ??= { error };
      }
    }
    if (failure !== undefined) throw failure.error;
  }
}

/** `Listeners` of many things alike (each file, each channel), kept while anybody listens. */
export class KeyedListeners<Key, Listener> {
  readonly #by = new Map<Key, Listeners<Listener>>();

  add(key: Key, listener: Listener): () => void {
    const all = this.#by.get(key) ?? new Listeners<Listener>();
    this.#by.set(key, all);
    const off = all.add(listener);
    return () => {
      off();
      if (all.size === 0 && this.#by.get(key) === all) this.#by.delete(key);
    };
  }

  /** What is listened to now. */
  keys(): readonly Key[] {
    return [...this.#by.keys()];
  }

  tell(key: Key, ...said: SaidTo<Listener>): void {
    this.#by.get(key)?.tell(...said);
  }
}
