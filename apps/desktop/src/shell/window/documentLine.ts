/**
 * What the command line the document opens itself (`<D-q>:`, where no
 * Editor has the keys) shares, as one opened in an Editor shares that
 * Editor's (`EditorController.lineServices`): the person's settings, as
 * main has their global layers (`ShellBridge.onEditorSettings`), and
 * registers of its own. Made on first use, kept for the document's life.
 */

import { builtinRegistry } from "../../editor/core/builtins";
import { OptionStore } from "../../editor/core/optionStore";
import { RegisterStore } from "../../editor/core/registers";
import {
  EditorHub,
  StateStore,
  type SharedServices,
} from "../../editor/core/execute";
import { shellBridge } from "./bridge";

let made: SharedServices | undefined;

export function documentLineServices(
  say: (refused: string) => void,
): SharedServices {
  if (made !== undefined) return made;
  const options = new OptionStore(builtinRegistry());
  shellBridge().onEditorSettings((layers) => {
    const refused = options.setLayers({
      declarations: layers.declarations,
      file: layers.file,
      run: layers.run,
    });
    if (refused.length > 0)
      say(`エディタの設定の一部を適用できませんでした: ${refused.join(", ")}`);
  });
  made = {
    options,
    registers: new RegisterStore(undefined, {
      lastInserted: () => undefined,
      fileName: () => undefined,
      lastSearch: () => undefined,
    }),
    state: new StateStore(),
    hub: new EditorHub(),
  };
  return made;
}
