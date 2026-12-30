import { useSyncExternalStore } from "react";
import type { EditorController } from "./controller";
import type { Chrome } from "./pageChrome";

export const useChrome = (controller: EditorController): Chrome =>
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
