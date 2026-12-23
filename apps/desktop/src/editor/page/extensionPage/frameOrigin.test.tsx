// @vitest-environment jsdom
/**
 * What an extension's frame view sends its iframe goes to the frame's own
 * origin (`devhub-frame://<token>`), never to whatever document the iframe
 * holds (`Frame.tsx`); and it hears only that iframe's window. The keys its
 * page is given are its.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import { act, cleanup, render } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { Json } from "../../../../../../packages/extension-api/devhub";
import { FrameView } from "./Frame";
import {
  place,
  registerRegion,
  resetKeyboardForTests,
} from "../../../shell/window/keyboard";
import type { ExtensionPage } from "./surface";
import { fakeOf } from "../../../model/fake.testKit";

beforeAll(() => {
  // jsdom has no pointer events: one is a mouse event with a pointer's id.
  globalThis.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
  Element.prototype.checkVisibility ??= () => true;
});
afterEach(() => {
  cleanup();
  resetKeyboardForTests();
});

const TOKEN = "0123456789abcdef0123";

function fakePage() {
  const listeners = new Set<() => void>();
  let post: ((message: Json) => void) | undefined;
  const heard: Json[] = [];
  const opened: unknown[] = [];
  let shown = true;
  const page = fakeOf<ExtensionPage>("ExtensionPage", {
    state: { region: "r" },
    clickView: () => undefined,
    get shown() {
      return shown;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    frameFailure: () => undefined,
    openFrame: (_source: unknown, theme: unknown) => {
      opened.push(theme);
      return Promise.resolve(TOKEN);
    },
    closeFrame: () => undefined,
    attachFrame: (_region: string, frame: { post: (m: Json) => void }) => {
      post = frame.post;
      return () => undefined;
    },
    frameMessage: (_id: string, message: Json) => heard.push(message),
  });
  const setShown = (now: boolean) => {
    shown = now;
    for (const listener of [...listeners]) listener();
  };
  return {
    page,
    heard,
    opened,
    setShown,
    post: (message: Json) => post?.(message),
  };
}

describe("an extension's frame", () => {
  it("is sent its messages at its own origin, once it is ready, and is the only window heard", async () => {
    const { page, heard, post } = fakePage();
    const { container } = render(
      <FrameView
        page={page}
        region="r"
        node={{ type: "frame", id: "f", source: { page: "index.html" } }}
        current
      />,
    );
    await act(() => Promise.resolve());
    const iframe = container.querySelector("iframe");
    // Its id is a name for who cannot see it, never a hover over the frame.
    expect(iframe?.getAttribute("aria-label")).toBe("f");
    expect(iframe?.hasAttribute("title")).toBe(false);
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
    // What it looks like first: its messages are drawn in it.
    expect(sent.mock.calls).toEqual([
      [
        { devhubFrame: { kind: "theme", properties: [] } },
        `devhub-frame://${TOKEN}`,
      ],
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

  it("is told the theme as it is ready and at each change, once", async () => {
    const root = document.documentElement;
    root.style.setProperty("--surface", "#111111");
    onTestFinished(() => {
      root.removeAttribute("style");
    });
    const { page, opened } = fakePage();
    const { container } = render(
      <FrameView
        page={page}
        region="r"
        node={{ type: "frame", id: "f", source: { page: "index.html" } }}
        current
      />,
    );
    await act(() => Promise.resolve());
    const own = container.querySelector("iframe")!.contentWindow!;
    const sent = vi
      .spyOn(own, "postMessage")
      .mockImplementation(() => undefined);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: own,
          data: { devhubFrame: { kind: "ready" } },
        }),
      );
    });
    const properties = (surface: string) => [["--dh-surface", surface]];
    const theme = (surface: string) => [
      { devhubFrame: { kind: "theme", properties: properties(surface) } },
      `devhub-frame://${TOKEN}`,
    ];
    // Its document starts in it, before any message.
    expect(opened).toEqual([properties("#111111")]);
    expect(sent.mock.calls).toEqual([theme("#111111")]);
    root.style.setProperty("--surface", "#eeeeee");
    // Not a frame's to know: it is told nothing.
    await act(() => Promise.resolve());
    root.style.setProperty("--zoom", "2");
    await act(() => Promise.resolve());
    expect(sent.mock.calls).toEqual([theme("#111111"), theme("#eeeeee")]);
  });

  it("is told that its page went off screen and came back, once each, and as it is ready if it was off by then", async () => {
    const { page, setShown } = fakePage();
    const { container } = render(
      <FrameView
        page={page}
        region="r"
        node={{ type: "frame", id: "f", source: { page: "index.html" } }}
        current
      />,
    );
    await act(() => Promise.resolve());
    const own = container.querySelector("iframe")!.contentWindow!;
    const told: unknown[] = [];
    vi.spyOn(own, "postMessage").mockImplementation(((message: {
      devhubFrame: { kind: string; shown?: boolean };
    }) => {
      if (message.devhubFrame.kind === "shown")
        told.push(message.devhubFrame.shown);
    }) as typeof own.postMessage);
    act(() => setShown(false));
    expect(told).toEqual([]);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: own,
          data: { devhubFrame: { kind: "ready" } },
        }),
      );
    });
    expect(told).toEqual([false]);
    act(() => setShown(false));
    act(() => setShown(true));
    act(() => setShown(true));
    expect(told).toEqual([false, true]);
  });

  it("says where the pointer moved in it as a move over its element, which the window hears", async () => {
    const { page } = fakePage();
    const { container } = render(
      <FrameView
        page={page}
        region="r"
        node={{ type: "frame", id: "f", source: { page: "index.html" } }}
        current
      />,
    );
    await act(() => Promise.resolve());
    const iframe = container.querySelector("iframe")!;
    vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 50, 400, 300),
    );
    const moves: [number, number][] = [];
    const hear = (event: PointerEvent) =>
      moves.push([event.clientX, event.clientY]);
    window.addEventListener("pointermove", hear);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: { devhubFrame: { kind: "pointer", x: 390, y: 10 } },
        }),
      );
    });
    window.removeEventListener("pointermove", hear);
    expect(moves).toEqual([[490, 60]]);
  });

  /** The frame in a page of a pane, `data-focus-home` as `PageHostPage` is. */
  async function inPane() {
    const { container } = render(
      <div className="page" data-focus-home="" tabIndex={0}>
        <FrameView
          page={fakePage().page}
          region="r"
          node={{ type: "frame", id: "f", source: { page: "index.html" } }}
          current
        />
      </div>,
    );
    await act(() => Promise.resolve());
    const identity = {
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      of: "page",
      page: "me/review",
      pane: "1",
    } as const;
    registerRegion(identity, container);
    const iframe = container.querySelector("iframe")!;
    return {
      host: container.querySelector<HTMLElement>(".page")!,
      iframe,
      placed: () => {
        place({ identity, sequence: 1 });
      },
      says: (kind: string) => {
        act(() => {
          window.dispatchEvent(
            new MessageEvent("message", {
              source: iframe.contentWindow,
              data: { devhubFrame: { kind } },
            }),
          );
        });
      },
    };
  }

  it("takes the keys placed on its page before it was loaded, as it is", async () => {
    const { host, iframe, placed, says } = await inPane();
    placed();
    expect(document.activeElement).toBe(host);
    says("ready");
    expect(document.activeElement).toBe(iframe);
    // Given back (`<Esc><Esc>`), they stay the page's until it is given them again.
    host.focus();
    placed();
    expect(document.activeElement).toBe(host);
    host.blur();
    placed();
    expect(document.activeElement).toBe(iframe);
  });

  it("loaded, takes no key that was not placed on its page", async () => {
    const { iframe, placed, says } = await inPane();
    says("ready");
    expect(document.activeElement).toBe(document.body);
    placed();
    expect(document.activeElement).toBe(iframe);
  });

  it("off screen, gives the keys back that its script took", async () => {
    const { iframe, says } = await inPane();
    says("ready");
    const other = document.createElement("div");
    other.innerHTML = `<textarea data-focus-home=""></textarea>`;
    document.body.append(other);
    onTestFinished(() => {
      other.remove();
    });
    const identity = {
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      of: "page",
      page: "me/other",
      pane: "2",
    } as const;
    registerRegion(identity, other);
    place({ identity, sequence: 2 });
    const field = other.querySelector("textarea");
    expect(document.activeElement).toBe(field);
    iframe.closest(".page")!.setAttribute("inert", "");
    iframe.focus();
    says("entered");
    expect(document.activeElement).toBe(field);
  });

  it("pressed, is said to the window as its element's focus", async () => {
    const { iframe, says } = await inPane();
    says("ready");
    const heard = vi.fn();
    document.addEventListener("focusin", heard);
    // Chromium makes the frame's element the active one, and says no focusin.
    const active = vi
      .spyOn(document, "activeElement", "get")
      .mockReturnValue(iframe);
    says("entered");
    active.mockRestore();
    document.removeEventListener("focusin", heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0]?.[0]).toMatchObject({ target: iframe });
  });

  it("losing the focus to another frame, says that one's to the window", async () => {
    const { says } = await inPane();
    says("ready");
    const other = document.createElement("iframe");
    document.body.append(other);
    const heard = vi.fn();
    document.addEventListener("focusin", heard);
    const active = vi
      .spyOn(document, "activeElement", "get")
      .mockReturnValue(other);
    says("exited");
    active.mockRestore();
    document.removeEventListener("focusin", heard);
    other.remove();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0]?.[0]).toMatchObject({ target: other });
  });

  it("is allowed its scripts, its own origin and its forms' submit, and nothing more", async () => {
    const { iframe } = await inPane();
    expect(iframe.getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-forms",
    );
  });
});
