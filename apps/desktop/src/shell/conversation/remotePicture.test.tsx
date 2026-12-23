// @vitest-environment jsdom

/**
 * A picture from the web in Markdown: nothing is fetched as it is drawn, its
 * place says where it would come from, and one press shows the message's.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantEntry } from "../../model/conversation";
import { AssistantView } from "./AssistantView";
import { ConversationActionsProvider } from "./ConversationContext";
import { Markdown } from "./Markdown";
import { richHtmlOf } from "./MarkdownPreview";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import { fakeActions } from "./surface.testKit";

afterEach(cleanup);

const images = () =>
  [...document.querySelectorAll("img")].map((one) => one.src);
const places = () => [
  ...document.querySelectorAll<HTMLButtonElement>(
    ".conversation-remote-picture",
  ),
];

function drawn(children: React.ReactNode, actions = fakeActions()) {
  const paths = new PathLinks(actions.resolvePaths, actions.reportFailure);
  return render(
    <ConversationActionsProvider value={actions}>
      <PathLinksProvider value={paths}>{children}</PathLinksProvider>
    </ConversationActionsProvider>,
  );
}

const answer = (...texts: string[]) =>
  ({
    kind: "assistant",
    id: "e1",
    streaming: false,
    blocks: texts.map((markdown) => ({ kind: "text", markdown })),
  }) as unknown as AssistantEntry;

describe("a picture from the web in Markdown", () => {
  it("is not fetched as it is drawn; its place, the picture's own box, says its address", () => {
    drawn(
      <AssistantView
        entry={answer("![chart](https://example.com/one.png?words=here)")}
      />,
    );
    expect(images()).toEqual([]);
    const [place] = places();
    expect(place).toHaveTextContent("chart");
    expect(place).toHaveTextContent("https://example.com/one.png?words=here");
    const shape = place!.style.aspectRatio;
    fireEvent.click(place!);
    expect(images()).toEqual(["https://example.com/one.png?words=here"]);
    expect(
      document.querySelector<HTMLElement>(".conversation-picture-box")!.style
        .aspectRatio,
    ).toBe(shape);
  });

  it("is shown with every other of its message by one press, and no other message's", () => {
    drawn(
      <>
        <AssistantView
          entry={answer(
            "![](https://example.com/a.png) words",
            "| t |\n|---|\n| ![](https://example.com/b.png) |",
          )}
        />
        <Markdown source="![](https://example.com/c.png)" streaming={false} />
      </>,
    );
    expect(places()).toHaveLength(3);
    fireEvent.click(places()[0]!);
    expect(images()).toEqual([
      "https://example.com/a.png",
      "https://example.com/b.png",
    ]);
    expect(places()).toHaveLength(1);
  });

  it("is pressed on its own inside a link, and stays shown when its message is drawn anew", () => {
    const actions = fakeActions();
    const openLink = vi.spyOn(actions, "openLink");
    const source = "[![](https://example.com/badge.svg)](https://example.com/)";
    const first = drawn(
      <Markdown source={source} streaming={false} />,
      actions,
    );
    fireEvent.click(places()[0]!);
    expect(openLink).not.toHaveBeenCalled();
    first.unmount();
    drawn(<Markdown source={source} streaming={false} />);
    expect(images()).toEqual(["https://example.com/badge.svg"]);
  });

  it("says it did not load, and tries again at a press", () => {
    drawn(
      <Markdown source="![](https://example.com/gone.png)" streaming={false} />,
    );
    fireEvent.click(places()[0]!);
    fireEvent.error(document.querySelector("img")!);
    expect(places()[0]).toHaveTextContent("読み込めませんでした");
    fireEvent.click(places()[0]!);
    expect(images()).toEqual(["https://example.com/gone.png"]);
  });

  it("is a link to it in what is copied while nobody has fetched it", () => {
    const { container } = drawn(
      <Markdown
        source="![plan](https://example.com/plan.png)"
        streaming={false}
      />,
    );
    const html = richHtmlOf(container);
    expect(html).toContain('<a href="https://example.com/plan.png">plan</a>');
    expect(html).not.toContain("<img");
  });
});
