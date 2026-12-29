/**
 * What main answers the pages that draw the real `TitleBar`: a window named
 * `title` with nothing open. They run in a browser, where a fake that refuses
 * what a test does not name (`fakeOf`) cannot, for it is the test runner's.
 */

import { anAppearance } from "../../src/ipc/appShell.testKit";
import type { ShellPageBridge } from "../../src/ipc/contract";
import { standing } from "../../src/ipc/standing";
import type { ChordKeysWire } from "../../src/ipc/window";
import type { TitleBarMode } from "../../src/model/configTables/appearance";
import { bareSnapshot } from "../../src/shell/snapshot.fixture";

export function titleBarBridge({
  title,
  titleBar = "shown",
  keys,
}: {
  readonly title: string;
  readonly titleBar?: TitleBarMode;
  readonly keys?: ChordKeysWire | undefined;
}): ShellPageBridge {
  const snapshot = bareSnapshot();
  const answers: Partial<ShellPageBridge> = {
    dispatch: async () => ({ kind: "updated", snapshot }),
    onSnapshot: standing(snapshot),
    onTheme: () => () => undefined,
    onAppearance: standing(anAppearance({ titleBar })),
    onWindowTitle: standing(title),
    onChordKeys: standing(keys),
    raiseFailure: () => Promise.resolve(),
  };
  return answers as ShellPageBridge;
}
