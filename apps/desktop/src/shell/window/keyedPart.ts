/**
 * The parts of one kind drawn in the panes now (a question, a page that can
 * be searched), and the one the keys are for: the one in the region the
 * keyboard is placed on, or was before a sheet opened over it
 * (`keyboardPage`), a browser pane's while its page has the keys too; of two,
 * the one shown last. Main is told what there is where the keyboard is, so
 * that a key with nothing to do there is the page's own.
 */

import { sameJson } from "../../model/jsonValue";
import { keyboardPage, onKeyboardPage } from "./keyboard";

interface Part {
  /** Something of the part, for the region it is in. */
  readonly element: () => HTMLElement | null;
}

export class KeyedParts<T extends Part, Said> {
  readonly #parts = new Set<T>();
  /** Main places the keyboard (`install`); else it is the part's shown last. */
  #tell: ((said: Said) => void) | undefined;
  #told: Said;

  /** `says`: what main is told of the part the keys are for. */
  constructor(private readonly says: (here: T | undefined) => Said) {
    this.#told = says(undefined);
  }

  here(): T | undefined {
    const shown = [...this.#parts].reverse();
    if (this.#tell === undefined) return shown[0];
    const region = keyboardPage();
    return shown.find((one) => region?.contains(one.element()) === true);
  }

  /** The parts, what is said of them, or the keyboard's place changed. */
  readonly #moved = (): void => {
    const now = this.says(this.here());
    if (sameJson(now, this.#told)) return;
    this.#told = now;
    this.#tell?.(now);
  };

  /** Make a part known while it is drawn; answers its unregistering. */
  register(part: T): () => void {
    this.#parts.add(part);
    this.#moved();
    return () => {
      this.#parts.delete(part);
      // The same part's next registration comes in the same commit.
      queueMicrotask(this.#moved);
    };
  }

  /** Tell main what is here from now on. Once, for the document. */
  install(tell: (said: Said) => void): () => void {
    this.#tell = tell;
    // A document started over says it anew.
    tell(this.#told);
    this.#moved();
    const offPage = onKeyboardPage(this.#moved);
    return () => {
      offPage();
      this.#tell = undefined;
      this.#told = this.says(undefined);
    };
  }
}
