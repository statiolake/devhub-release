// @vitest-environment jsdom
/**
 * What an extension's frame view sends its iframe goes to the frame's own
 * origin (`devhub-frame://<token>`), never to whatever document the iframe
 * holds (`Frame.tsx`); and it hears only that iframe's window.
 */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Json } from "../../../../../../packages/extension-api/devhub";
import { FrameView } from "./Frame";
import type { ExtensionPage } from "./surface";

afterEach(cleanup);

const TOKEN = "0123456789abcdef0123";

function fakePage() {
  let post: ((message: Json) => void) | undefined;
  const heard: Json[] = [];
  const page = {
    subscribe: () => () => undefined,
    frameFailure: () => undefined,
    openFrame: () => Promise.resolve(TOKEN),
    closeFrame: () => undefined,
    attachFrame: (_region: string, frame: { post: (m: Json) => void }) => {
      post = frame.post;
      return () => undefined;
    },
    frameMessage: (_id: string, message: Json) => heard.push(message),
  } as unknown as ExtensionPage;
  return { page, heard, post: (message: Json) => post?.(message) };
}

describe("an extension's frame", () => {
  it("is sent its messages at its own origin, once it is ready, and is the only window heard", async () => {
    const { page, heard, post } = fakePage();
    const { container } = render(
      <FrameView
        page={page}
        region="r"
        node={{ type: "frame", id: "f", source: { page: "index.html" } }}
      />,
    );
    await act(() => Promise.resolve());
    const iframe = container.querySelector("iframe");
    expect(iframe?.getAttribute("src")).toBe(
      `devhub-frame://${TOKEN}/index.html`,
    );
    const own = iframe!.contentWindow!;
    const sent = vi
      .spyOn(own, "postMessage")
      .mockImplementation(() => undefined);
    const from = (source: Window, data: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { source, data }));
      });

    post({ waiting: 1 });
    expect(sent).not.toHaveBeenCalled();
    from(own, { devhubFrame: { kind: "ready" } });
    post({ now: 2 });
    expect(sent.mock.calls).toEqual([
      [
        { devhubFrame: { kind: "message", message: { waiting: 1 } } },
        `devhub-frame://${TOKEN}`,
      ],
      [
        { devhubFrame: { kind: "message", message: { now: 2 } } },
        `devhub-frame://${TOKEN}`,
      ],
    ]);

    from(window, { devhubFrame: { kind: "message", message: "not it" } });
    from(own, { devhubFrame: { kind: "message", message: "it" } });
    expect(heard).toEqual(["it"]);
  });
});
