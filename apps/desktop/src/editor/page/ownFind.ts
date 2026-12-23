/**
 * The Editor's own finding, as the document's finds hear it
 * (`shell/find/finds.ts`): in a window of text `find_in_page` is its `/`,
 * the next and the previous match its `n` and `N`, whatever keys the person
 * has for them. So the `:` line and the key help name the keys that find
 * here, and choosing the command there does it. A Markdown preview has the
 * find bar and the file tree its own filter: neither is this.
 */

import { ownBuffer } from "../session/ownBuffers";
import { isTyping } from "../core/types";
import { registerFind } from "../../shell/find/finds";
import type { FindAct } from "../../ipc/window";
import {
  searchForward,
  searchNext,
  searchPrevious,
} from "../core/motions/search";
import type { KeyedEntry } from "../core/keymapTables";
import type { EditorController } from "./controller";
import type { PreviewWindowsModel } from "./markdownPreview/preview";
import { onPersonBindings, personGeneration } from "./personKeymap";

/** What each is here, and does whatever keys the person has for it. */
const ACTS = {
  open: searchForward,
  next: searchNext,
  previous: searchPrevious,
} as const satisfies Record<FindAct, KeyedEntry>;

/** Tell what the current window finds by, until ended. */
export function followOwnFind(
  controller: Pick<
    EditorController,
    | "session"
    | "windows"
    | "target"
    | "act"
    | "keysOf"
    | "subscribe"
    | "diskDiff"
  >,
  preview: Pick<PreviewWindowsModel, "current">,
): () => void {
  let told: { readonly host: HTMLElement; readonly keys: number } | undefined;
  let end: () => void = () => undefined;
  const tell = (): void => {
    const current = controller.windows.current;
    const host =
      current === undefined ||
      preview.current ||
      current.buffer === ownBuffer(controller.session, "files")
        ? undefined
        : current.host;
    const keys = personGeneration();
    if (told?.host === host && (host === undefined || told?.keys === keys))
      return;
    end();
    end = () => undefined;
    told = undefined;
    if (host === undefined) return;
    told = { host, keys };
    const own = {
      open: controller.keysOf("motion", ACTS.open.id),
      next: controller.keysOf("motion", ACTS.next.id),
      previous: controller.keysOf("motion", ACTS.previous.id),
    } satisfies Record<FindAct, readonly string[]>;
    end = registerFind({
      element: () => host,
      open: { own },
      act: (act) => {
        const { target, diskDiff } = controller;
        // Its search is normal mode's: insert mode is left as `<Esc>` does.
        if (isTyping(target.mode)) target.handleKey("<Esc>");
        // Compared with the disk, what is searched is the view.
        if (!diskDiff.does(ACTS[act])) controller.act(ACTS[act]);
      },
    });
  };
  const offs = [controller.subscribe(tell), onPersonBindings(tell)];
  tell();
  return () => {
    for (const off of offs) off();
    end();
  };
}
