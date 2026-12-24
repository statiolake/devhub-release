/**
 * A drawing's side of the render service (`renderService.ts`): the tree or
 * the colouring it asks for, now when the service has it, else once it
 * arrives. What costs — parsing, colouring — is made off the document's
 * thread; what is left here is laying out its answer.
 */

import type { Root } from "hast";
import { useContext, useEffect, useMemo, useState } from "react";
import type { Colouring, GrammarId } from "../highlight";
import type { MarkdownMode } from "./markdownHast";
import {
  colourKey,
  documentRenderService,
  markdownKey,
  RenderContext,
  type RenderService,
} from "./renderService";

export function useRenderService(): RenderService {
  return useContext(RenderContext) ?? documentRenderService();
}

/**
 * The answer for `key`: at once when it is known, else `undefined` until it
 * arrives — or, with `keepLast`, the last answer this drawing had, for a
 * drawing whose source changed (a preview being typed into) to stay drawn
 * until its new tree is there. A request that fails is not caught here: the
 * rejection reaches the document's root handler, said.
 */
function useAnswer<T>(
  key: string | undefined,
  ask: () => T | Promise<T>,
  keepLast: boolean,
): T | undefined {
  const [held, setHeld] = useState<{ key: string; value: T } | undefined>(
    undefined,
  );
  // Asked once per key: the service answers a repeated question from what
  // it kept, and a promise is the same promise until it settles.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => (key === undefined ? undefined : ask()), [key]);
  const pending = now instanceof Promise ? now : undefined;
  useEffect(() => {
    if (pending === undefined || key === undefined) return;
    let current = true;
    void pending.then((value) => {
      if (current) setHeld({ key, value });
    });
    return () => {
      current = false;
    };
  }, [pending, key]);
  if (now !== undefined && pending === undefined) return now as T;
  if (held !== undefined && (held.key === key || keepLast)) return held.value;
  return undefined;
}

/** A Markdown document's tree (`markdownHast.ts`). */
export function useMarkdownTree(
  source: string | undefined,
  mode: MarkdownMode,
  keepLast = false,
): Root | undefined {
  const service = useRenderService();
  return useAnswer(
    source === undefined ? undefined : markdownKey(source, mode),
    () => service.markdown(source!, mode),
    keepLast,
  );
}

/**
 * The trees of finished answers, asked for ahead of their drawing, which
 * then has them at once: nothing when all are known, else a promise that
 * settles when each is made. One that fails says so when it is drawn, where
 * it is asked for again.
 */
export function askTrees(
  service: RenderService,
  sources: readonly string[],
): Promise<unknown> | undefined {
  const asked = sources
    .map((source) => service.markdown(source, "settled"))
    .filter((answer) => answer instanceof Promise);
  return asked.length === 0 ? undefined : Promise.allSettled(asked);
}

/** A code block's colouring, or `undefined` while it is made (drawn plain). */
export function useColouring(
  code: string,
  grammar: GrammarId | undefined,
): Colouring | undefined {
  const service = useRenderService();
  return useAnswer(
    grammar === undefined ? undefined : colourKey(code, grammar),
    () => service.colour(code, grammar!),
    false,
  );
}
