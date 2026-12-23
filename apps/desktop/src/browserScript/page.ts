/**
 * A `browser run` script's page (`main/browser/scriptPage.ts`): it starts
 * the script's Worker and hands it the run's port. The page itself runs
 * nothing of the script's; it says so on the port when the Worker cannot
 * start.
 */

import type { FromScript, ScriptStart } from "./protocol.js";

window.addEventListener(
  "message",
  (event: MessageEvent<ScriptStart>) => {
    const port = event.ports[0];
    if (event.origin !== window.location.origin || port === undefined) return;
    const worker = new Worker(new URL("./worker.js", window.location.href));
    worker.onmessage = ({ data }: MessageEvent<FromScript>) =>
      port.postMessage(data);
    port.onmessage = ({ data }: MessageEvent<unknown>) =>
      worker.postMessage(data);
    worker.onerror = (failure) => {
      failure.preventDefault();
      const said: FromScript = {
        kind: "done",
        ok: false,
        message: failure.message || "スクリプトのワーカーを始められなかった。",
      };
      port.postMessage(said);
    };
    worker.postMessage(event.data);
  },
  { once: true },
);
