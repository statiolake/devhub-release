// @vitest-environment jsdom

/**
 * A picture from the web in Markdown: nothing is fetched as it is drawn, its
 * place says where it would come from, and one press shows the message's.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantView } from "./AssistantView";
import { ConversationActionsProvider } from "./ConversationContext";
import { Markdown } from "./Markdown";
import { richHtmlOf } from "./MarkdownPreview";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import { fakeActions } from "./surface.testKit";
import { anAssistantEntry } from "../../model/conversation.testKit";
import { entryId, imageAtUrl, imageOfBytes } from "../../model/conversation";
import { ImageStrip } from "./EntryParts";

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
  anAssistantEntry({
    id: entryId("e1"),
    streaming: false,
    blocks: texts.map((markdown) => ({
      kind: "text" as const,
      markdown,
    })),
  });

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
    // Shown, a click on it is the link's.
    expect(document.querySelector('[role="button"]')).toBeNull();
  });

  it("opens large at a click or Return once shown, and is given the keys its place had", () => {
    drawn(
      <Markdown
        source="![plan](https://example.com/large.png)"
        streaming={false}
      />,
    );
    places()[0]!.focus();
    fireEvent.click(places()[0]!);
    const shown = document.querySelector<HTMLElement>('[role="button"]')!;
    expect(shown).toHaveAccessibleName("plan を開く");
    expect(shown).toHaveFocus();
    fireEvent.keyDown(shown, { key: "Enter" });
    expect(document.querySelector('[role="dialog"] img')).toHaveAttribute(
      "src",
      "https://example.com/large.png",
    );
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

describe("a picture from the web among what a tool gave back", () => {
  it("is not fetched as it is drawn nor by a step in the lightbox; a press there shows it", () => {
    drawn(
      <ImageStrip
        images={[
          imageAtUrl("https://example.com/tool.png"),
          imageOfBytes("image/png", "AAAA"),
        ]}
      />,
    );
    expect(images()).toEqual(["data:image/png;base64,AAAA"]);
    fireEvent.click(document.querySelector(".conversation-image-open")!);
    fireEvent.keyDown(document.querySelector('[role="dialog"]')!, {
      key: "ArrowLeft",
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).toHaveTextContent("1 / 2");
    expect(images()).not.toContain("https://example.com/tool.png");
    const place = dialog.querySelector<HTMLElement>(
      ".conversation-remote-picture",
    )!;
    expect(place).toHaveTextContent("https://example.com/tool.png");
    expect(place).toHaveTextContent("押すと Web の画像をまとめて読み込みます");
    place.focus();
    fireEvent.click(place);
    expect(dialog.querySelector("img")!.src).toBe(
      "https://example.com/tool.png",
    );
    // The place had the keys: the dialog has them, so the arrows go on.
    expect(dialog).toHaveFocus();
  });

  it("is, once shown, opened, copied and saved as any other", async () => {
    const src = "https://example.com/shots/before.png?size=2";
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
    let choose = "copy-image";
    const actions = fakeActions({
      showContextMenu: vi.fn(() => Promise.resolve(choose)),
      readWebPicture: vi.fn(() =>
        Promise.resolve({ mediaType: "image/png", bytes: png }),
      ),
    });
    drawn(<ImageStrip images={[imageAtUrl(src)]} />, actions);
    fireEvent.click(places()[0]!);
    const shown = () =>
      document.querySelector<HTMLElement>(".conversation-image-open")!;
    fireEvent.contextMenu(shown());
    await waitFor(() => {
      expect(actions.writeClipboardImage).toHaveBeenCalled();
    });
    expect(actions.readWebPicture).toHaveBeenCalledWith(src);
    choose = "save-image";
    fireEvent.contextMenu(shown());
    await waitFor(() => {
      expect(actions.saveSlideImages).toHaveBeenCalledWith({
        images: [png],
        name: "before",
      });
    });
    fireEvent.click(shown());
    expect(document.querySelector('[role="dialog"] img')).toHaveAttribute(
      "src",
      src,
    );
  });
});
