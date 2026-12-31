/**
 * The Editor's own finding, as the document's finds hear it
 * (`shell/find/finds.ts`), so the command line and the key help name the keys
 * that find here. A window that draws no text has nothing for it: a Markdown
 * preview has the find bar, the file tree its own search and the LSP trace its
 * filters.
 */

import { isDrawnKind } from "../../model/editorSessionFile";
import { bufferOf } from "../session/model";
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
import { onPersonBindings, personGeneration } from "./personKeymap";

/** The entry each act is, whatever keys the person has for it. */
const ACTS = {
  open: searchForward,
  next: searchNext,
  previous: searchPrevious,
} as const satisfies Record<FindAct, KeyedEntry>;

/** Returns what ends it. */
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
): () => void {
  let told: { readonly host: HTMLElement; readonly keys: number } | undefined;
  let end: () => void = () => undefined;
  const tell = (): void => {
    const current = controller.windows.current;
    const host =
      current === undefined ||
      isDrawnKind(bufferOf(controller.session, current.bufferId).kind)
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
      here: { kind: "own", own },
      act: (act) => {
        const { target, diskDiff } = controller;
        // Its search is normal mode's: insert mode is left as `<Esc>` does.
        if (isTyping(target.mode)) target.handleKey("<Esc>");
        // What is searched is the comparison's view.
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
