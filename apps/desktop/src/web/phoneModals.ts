/**
 * The sheets open on the phone's page (`docs/web-ui.md`, "Sheets"), for what
 * the phone asked. The window's are main's (`main/shell/modals.ts`), and
 * neither shows in the other.
 */

import { modalPlace, type ModalRequest, type OpenModal } from "../ipc/modals";
import { Listeners } from "../model/listeners";

export class PhoneModals {
  #open: readonly OpenModal[] = [];
  #next = 1;
  readonly #listeners = new Listeners<(open: readonly OpenModal[]) => void>();

  readonly open = (request: ModalRequest): string => {
    const made = { id: `phone:${String(this.#next++)}`, request };
    const place = modalPlace(made);
    this.#set([...this.#open.filter((one) => modalPlace(one) !== place), made]);
    return made.id;
  };

  readonly close = (id: string): void => {
    this.#set(this.#open.filter((one) => one.id !== id));
  };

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
