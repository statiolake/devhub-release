// @vitest-environment jsdom
/**
 * What a turn's start draws again of the answers before it. Which entries end
 * an answer changes there, and a long conversation's every answer has its
 * Markdown on the thread the keys come to (`test/latency`).
 */

import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AssistantEntry } from "../../model/conversation";
import { AssistantView } from "./AssistantView";
import {
  AnswerCopiesProvider,
  ConversationActionsProvider,
} from "./ConversationContext";
import { fakeActions } from "./surface.testKit";
import { assistant } from "./transcripts.fixture";

const drawn = vi.hoisted(() => [] as string[]);
vi.mock("./Markdown", () => ({
  Markdown: ({ source }: { readonly source: string }) => {
    drawn.push(source);
    return <p>{source}</p>;
  },
}));

it("no answer's Markdown is drawn again when another entry ends one", () => {
  const first = assistant("a1", "one") as AssistantEntry;
  const second = assistant("a2", "two") as AssistantEntry;
  const answers = (
    <ConversationActionsProvider value={fakeActions()}>
      <AssistantView entry={first} />
      <AssistantView entry={second} />
    </ConversationActionsProvider>
  );
  const ending = (...ends: readonly AssistantEntry[]) => (
    <AnswerCopiesProvider
      value={{ ends: new Set(ends.map(({ id }) => id)), source: () => "" }}
    >
      {answers}
    </AnswerCopiesProvider>
  );
  const { container, rerender } = render(ending(first));
  expect(container.querySelectorAll("button")).toHaveLength(1);
  rerender(ending(first, second));
  expect(container.querySelectorAll("button")).toHaveLength(2);
  expect(drawn).toEqual(["one", "two"]);
});
