/**
 * `vim(…)` over the engine's read-only view mode (`core/view/mode.ts`), with a
 * page's `actions` bound, recording what the view handed the page.
 */

import { builtinRegistry } from "./builtins";
import {
  viewPort,
  viewRegistry,
  type ViewAction,
  type BufferSelection,
} from "./view/mode";
import { Vim, type VimOptions } from "./vim.testKit";

export interface ViewVimOptions
  extends Omit<VimOptions, "registry" | "entries" | "readOnly"> {
  readonly actions?: readonly ViewAction[];
}

export class ViewVim extends Vim {
  readonly taken: { name: string; selection: BufferSelection }[] = [];
  /** How many times `g?` was pressed. */
  helps = 0;
  /** How many times the Editor's copy was pressed. */
  copies = 0;

  constructor(notation: string, options: ViewVimOptions = {}) {
    super(notation, {
      ...options,
      registry: viewRegistry(builtinRegistry("mac"), options.actions ?? []),
      readOnly: true,
    });
    const services = this.services;
    if (!services) throw new Error("viewVim(…): no services");
    services.state.set(viewPort, this.buffer.id, {
      action: (name, selection) => {
        this.taken.push({ name, selection });
      },
      help: () => {
        this.helps += 1;
      },
      copy: () => {
        this.copies += 1;
      },
    });
  }
}

export function viewVim(notation: string, options?: ViewVimOptions): ViewVim {
  return new ViewVim(notation, options);
}
