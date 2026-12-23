/**
 * A render worker's own order (`renderWorker.ts`): a tree asked for while
 * code waits for its colours is made before them, and every request is
 * answered.
 */

import { afterEach, expect, it, vi } from "vitest";
import type { RenderAnswer, RenderRequest } from "./renderService";

type Listener = (event: {
  readonly data: { readonly id: number; readonly request: RenderRequest };
}) => void;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("makes a tree between two colourings asked for before it", async () => {
  const listeners: Listener[] = [];
  const ask = (id: number, request: RenderRequest) => {
    for (const listener of listeners) listener({ data: { id, request } });
  };
  const answers: RenderAnswer[] = [];
  vi.stubGlobal("addEventListener", (_: string, listener: Listener) =>
    listeners.push(listener),
  );
  vi.stubGlobal("postMessage", (answer: RenderAnswer) => {
    answers.push(answer);
    if (answer.id === 1)
      ask(4, { kind: "markdown", source: "**b**", mode: "settled" });
  });
  await import("./renderWorker");
  for (const id of [1, 2, 3])
    ask(id, { kind: "colour", code: `let x = ${id};`, grammar: "rust" });
  await vi.waitFor(() => expect(answers).toHaveLength(4), { timeout: 10_000 });
  expect(answers.map((answer) => answer.id)).toEqual([1, 4, 2, 3]);
  expect(answers.every((answer) => answer.ok)).toBe(true);
});
