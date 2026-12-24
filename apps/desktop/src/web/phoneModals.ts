/**
 * The sheets open on the phone's page (`docs/web-ui.md`, "Sheets"): the
 * window's own (`shell/picker`), drawn here for what the phone asked. The
 * window's set is main's (`main/shell/modals.ts`); this one is the page's, and
 * neither shows in the other.
 */

import type { ModalRequest, OpenModal } from "../ipc/modals";
import { Listeners } from "../model/listeners";

export class PhoneModals {
  #open: readonly OpenModal[] = [];
  #next = 1;
  readonly #listeners = new Listeners<(open: readonly OpenModal[]) => void>();

  /** One of a kind at a time: a later one takes the earlier's place. */
  readonly open = (request: ModalRequest): string => {
    const id = `phone:${String(this.#next++)}`;
    this.#set([
      ...this.#open.filter((one) => one.request.kind !== request.kind),
      { id, request },
    ]);
    return id;
  };

  readonly close = (id: string): void => {
    this.#set(this.#open.filter((one) => one.id !== id));
  };

  /** As a state is heard: how it stands, then each change. */
  readonly listen = (
    listener: (open: readonly OpenModal[]) => void,
  ): (() => void) => {
    listener(this.#open);
    return this.#listeners.add(listener);
  };

  #set(open: readonly OpenModal[]): void {
    this.#open = open;
    this.#listeners.tell(open);
  }
}
