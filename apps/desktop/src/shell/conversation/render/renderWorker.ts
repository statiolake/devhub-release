/**
 * A conversation render worker (`renderService.ts`): Markdown parsed to its
 * tree, and code coloured, off the window's thread. One request at a time,
 * answered by id; a request that fails is answered with why, never dropped.
 *
 * A tree goes before a colouring asked for earlier: what an answer looks like
 * and how tall it is waits for its tree, and code is read as well while its
 * colours are made. So each colouring is a task of its own, and a tree asked
 * for meanwhile is made between two of them.
 */

import { failureStack } from "../../../model/failure";
import { colourCode } from "./colourCode";
import { markdownToHast } from "./markdownHast";
import { nextTask } from "../nextTask";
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

/** The colourings asked for, up to the last one. */
let coloured: Promise<unknown> = Promise.resolve();

/** `colour` after the colourings before it, in a task of its own. */
function inTurn<T>(colour: () => Promise<T>): Promise<T> {
  const mine = coloured
    .then(() => new Promise<void>((resolve) => nextTask(resolve)))
    .then(colour);
  coloured = mine.catch(() => undefined);
  return mine;
}

scope.addEventListener("message", (event) => {
  const { id, request } = event.data;
  void (async () => {
    try {
      const value =
        request.kind === "markdown"
          ? markdownToHast(request.source, request.mode)
          : await inTurn(() => colourCode(request.code, request.grammar));
      scope.postMessage({ id, ok: true, value });
    } catch (error) {
      scope.postMessage({
        id,
        ok: false,
        error: failureStack(error),
      });
    }
  })();
});
