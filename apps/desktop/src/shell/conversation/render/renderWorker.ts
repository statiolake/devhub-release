/**
 * A conversation render worker (`renderService.ts`): Markdown parsed to its
 * tree, and code coloured, off the window's thread. One request at a time,
 * answered by id; a request that fails is answered with why, never dropped.
 */

import { colourCode } from "./colourCode";
import { markdownToHast } from "./markdownHast";
import type { RenderAnswer, RenderRequest } from "./renderService";

const scope = globalThis as unknown as {
  addEventListener(
    type: "message",
    listener: (
      event: MessageEvent<{ id: number; request: RenderRequest }>,
    ) => void,
  ): void;
  postMessage(answer: RenderAnswer): void;
};

scope.addEventListener("message", (event) => {
  const { id, request } = event.data;
  void (async () => {
    try {
      const value =
        request.kind === "markdown"
          ? markdownToHast(request.source, request.mode)
          : await colourCode(request.code, request.grammar);
      scope.postMessage({ id, ok: true, value });
    } catch (error) {
      scope.postMessage({
        id,
        ok: false,
        error:
          error instanceof Error
            ? (error.stack ?? error.message)
            : String(error),
      });
    }
  })();
});
