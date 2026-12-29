/**
 * A web frame's files are read by the surface whose frame it is, though
 * the document holds a surface per Workspace and main asks the document:
 * another Workspace's surface never
 * answers for it.
 */

import { describe, expect, it, vi } from "vitest";
import {
  FRAME_GONE,
  type WebFrameAnswerWire,
  type WebFrameReadWire,
  type WebFramesBridge,
} from "../../../ipc/webFrames";
import { RPC_ERRORS, RpcError, type RpcPeer } from "../../../ipc/extensionHost";
import { PageSurface } from "./surface";
import { fakeOf } from "../../../model/fake.testKit";

/** The document's one bridge to main: the reads main asks, the answers. */
function fakeBridge() {
  const listeners: ((request: WebFrameReadWire) => void)[] = [];
  const answers: WebFrameAnswerWire[] = [];
  const bridge: WebFramesBridge = {
    register: () => Promise.resolve(),
    unregister: () => undefined,
    onRead: (listener) => {
      listeners.push(listener);
      return () => undefined;
    },
    answer: (answer) => {
      answers.push(answer);
    },
  };
  const read = (request: WebFrameReadWire): void => {
    for (const listener of listeners) listener(request);
  };
  return { bridge, listeners, answers, read };
}

/** A UI host that reads every frame file as `text` and opens no page. */
function fakeHost(text: string): RpcPeer {
  return fakeOf<RpcPeer>("RpcPeer", {
    closed: false,
    on: () => undefined,
    notify: () => undefined,
    request: (method: string) =>
      method === "frame/read"
        ? Promise.resolve({ bytes: btoa(text) })
        : new Promise(() => undefined),
  });
}

describe("a page surface's web frames", () => {
  it("are read by their own surface, one answer per read, when another Workspace's surface shares the document", async () => {
    const { bridge, listeners, answers, read } = fakeBridge();
    const first = new PageSurface();
    first.useFrames(bridge);
    const second = new PageSurface();
    second.useFrames(bridge);
    // One listener for the document, not one per surface.
    expect(listeners).toHaveLength(1);
    first.connect(fakeHost("first's"));
    const page = second.open("review", "review");
    second.connect(fakeHost("<html>diff</html>"));
    const token = await second.openFrame(page, { page: "index.html" }, []);

    read({ id: 1, token, path: "index.html" });
    await vi.waitFor(() => {
      expect(answers).toHaveLength(1);
    });
    expect(answers[0]).toEqual({
      id: 1,
      bytes: new TextEncoder().encode("<html>diff</html>"),
    });
  });

  it("closed, says so in words that say what to do, never its token", async () => {
    const { bridge, answers, read } = fakeBridge();
    const surface = new PageSurface();
    surface.useFrames(bridge);
    const page = surface.open("review", "review");
    surface.connect(fakeHost("x"));
    const token = await surface.openFrame(page, { page: "index.html" }, []);
    surface.closeFrame(token);

    read({ id: 2, token, path: "index.html" });
    await vi.waitFor(() => {
      expect(answers).toHaveLength(1);
    });
    expect(answers[0]).toEqual({ id: 2, error: FRAME_GONE });
    expect(FRAME_GONE).not.toContain(token);
  });

  it("is closed only by the surface it is of", async () => {
    const { bridge, answers, read } = fakeBridge();
    const owner = new PageSurface();
    owner.useFrames(bridge);
    const other = new PageSurface();
    other.useFrames(bridge);
    const page = owner.open("review", "review");
    owner.connect(fakeHost("kept"));
    const token = await owner.openFrame(page, { page: "index.html" }, []);
    other.closeFrame(token);

    read({ id: 3, token, path: "index.html" });
    await vi.waitFor(() => {
      expect(answers).toHaveLength(1);
    });
    expect(answers[0]).toEqual({
      id: 3,
      bytes: new TextEncoder().encode("kept"),
    });
  });
});

describe("a page that could not be opened", () => {
  it("is opened again when asked, and takes the keys back", async () => {
    let refuse = true;
    const opened: string[] = [];
    const surface = new PageSurface();
    const back = vi.fn();
    surface.connect(
      fakeOf<RpcPeer>("RpcPeer", {
        closed: false,
        on: () => undefined,
        notify: () => undefined,
        request: (method: string) => {
          opened.push(method);
          return refuse
            ? Promise.reject(
                new RpcError({
                  code: RPC_ERRORS.refused,
                  message: "not approved",
                }),
              )
            : new Promise(() => undefined);
        },
      }),
    );
    const page = surface.open("review", "review");
    page.takeKeys = back;
    await vi.waitFor(() => {
      expect(page.status).toEqual({ kind: "failed", detail: "not approved" });
    });
    refuse = false;
    page.openAgain();
    expect(page.status).toEqual({ kind: "starting" });
    expect(opened).toEqual(["page/open", "page/open"]);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("says why its part failed before it drew it, and not once it is drawn", async () => {
    const heard = new Map<string, (params: never) => void>();
    const surface = new PageSurface();
    surface.connect(
      fakeOf<RpcPeer>("RpcPeer", {
        closed: false,
        on: (method: string, listener: (params: never) => void) => {
          heard.set(method, listener);
        },
        notify: () => undefined,
        // The page is open before its part has drawn, or failed.
        request: () => Promise.resolve(null),
      }),
    );
    const say = (method: string, params: unknown) =>
      heard.get(method)?.(params as never);
    const failed = { message: "the host is down", refused: true };
    const page = surface.open("review", "review");
    await Promise.resolve();
    say("page/failed", { surfacePage: page.id, ...failed });
    expect(page.status).toEqual({ kind: "failed", detail: "the host is down" });
    page.openAgain();
    await Promise.resolve();
    say("page/render", { surfacePage: page.id, regions: [] });
    say("page/failed", { surfacePage: page.id, ...failed });
    expect(page.status.kind).not.toBe("failed");
  });
});
