/**
 * What the command line the document opens itself (`<D-q>:`, where no
 * Editor has the keys) shares, as one opened in an Editor shares that
 * Editor's (`EditorController.lineServices`): the person's settings, as
 * main has their global layers (`ShellBridge.onEditorSettings`), and
 * registers of its own, with the system clipboard as `"+` and `"*`: a copy
 * the engine reads synchronously, read again each time a line opens (asked
 * for these), when the window gets the focus and after each write, as an
 * Editor keeps its own (`ClipboardPort`). Made on first use, kept for the
 * document's life.
 */

import { NOT_ALL_APPLIED } from "../../model/editorSettings";
import { builtinRegistry } from "../../editor/core/builtins";
import { hostPlatform } from "../../model/keyNotation";
import { OptionStore } from "../../editor/core/optionStore";
import { RegisterStore, type ClipboardPort } from "../../editor/core/registers";
import {
  lineServicesOf,
  type SharedServices,
} from "../../editor/core/services";
import { shellBridge } from "./bridge";

let made: { services: SharedServices; refresh: () => void } | undefined;

/** The system clipboard as the document's line reads it: a copy kept fresh. */
function keptClipboard(): { port: ClipboardPort; refresh: () => void } {
  const bridge = shellBridge();
  let text = "";
  let seq = 0;
  const refresh = () => {
    const asked = (seq += 1);
    void bridge.readClipboard().then((now) => {
      if (asked === seq) text = now;
    });
  };
  refresh();
  window.addEventListener("focus", refresh);
  return {
    port: {
      read: () => text,
      write: (written) => {
        text = written;
        seq += 1;
        void bridge.writeClipboard(written).then(refresh);
      },
    },
    refresh,
  };
}

export function documentLineServices(
  say: (refused: string) => void,
): SharedServices {
  if (made !== undefined) {
    // A line opens: the clipboard may have changed inside the window (a
    // terminal's copy), which no focus event says.
    made.refresh();
    return made.services;
  }
  const clipboard = keptClipboard();
  const options = new OptionStore(builtinRegistry(hostPlatform()));
  shellBridge().onEditorSettings((layers) => {
    const refused = options.setLayers({
      declarations: layers.declarations,
      file: layers.file,
      run: layers.run,
      runRevision: layers.runRevision,
    });
    if (refused.length > 0) say(`${NOT_ALL_APPLIED}: ${refused.join(", ")}`);
  });
  const services = lineServicesOf({
    options,
    registers: new RegisterStore(clipboard.port, {
      lastInserted: () => undefined,
      fileName: () => undefined,
      lastSearch: () => undefined,
    }),
  });
  made = { services, refresh: clipboard.refresh };
  return services;
}
