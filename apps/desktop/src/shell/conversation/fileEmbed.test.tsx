// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmbedFileWire } from "../../ipc/embeds";
import { ConversationActionsProvider } from "./ConversationContext";
import { EMBED_POLL_MS, isLocalSource } from "./FileEmbed";
import { Markdown } from "./Markdown";
import { fakeActions, type FakeActions } from "./surface.testKit";
import { fakeOf } from "../../model/fake.testKit";

const SVG = (word: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><text>${word}</text></svg>`;

function file(text: string | Uint8Array, signature = "1"): EmbedFileWire {
  return {
    // As main types it, by its name's ending (`embedType`).
    mediaType:
      typeof text !== "string"
        ? "image/png"
        : text.startsWith("<svg")
          ? "image/svg+xml"
          : "text/markdown",
    bytes: typeof text === "string" ? new TextEncoder().encode(text) : text,
    signature,
  };
}

/** Every element is on screen: jsdom lays nothing out. */
class Observer implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe() {
    this.callback(
      [
        fakeOf<IntersectionObserverEntry>("IntersectionObserverEntry", {
          isIntersecting: true,
        }),
      ],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

beforeEach(() => {
  globalThis.IntersectionObserver = Observer;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function draw(source: string, actions: FakeActions) {
  return render(
    <ConversationActionsProvider value={actions}>
      <Markdown source={source} streaming={false} />
    </ConversationActionsProvider>,
  );
}

function filesAt(files: Record<string, EmbedFileWire>) {
  return fakeActions({
    resolvePaths: vi.fn((_cwd: string | undefined, paths: readonly string[]) =>
      Promise.resolve(
        paths.map((path) =>
          `/w/${path}` in files ? `/w/${path}` : path in files ? path : null,
        ),
      ),
    ),
    readEmbedFile: vi.fn((path: string) =>
      Promise.resolve(files[path] ?? null),
    ),
    embedSignature: vi.fn((path: string) =>
      Promise.resolve(files[path]?.signature ?? null),
    ),
  });
}

describe("a file an answer embeds", () => {
  it("is a paragraph that is one image of a local path", () => {
    expect(isLocalSource("out/a.png")).toBe(true);
    expect(isLocalSource("/abs/a.png")).toBe(true);
    expect(isLocalSource("https://example.com/a.png")).toBe(false);
    expect(isLocalSource("data:image/png;base64,AA")).toBe(false);
    expect(isLocalSource("//cdn/a.png")).toBe(false);
  });

  it("draws a picture from its bytes", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
    const actions = filesAt({ "/w/out/plot.png": file(png) });
    draw("![the plot](out/plot.png)\n", actions);
    const image = await screen.findByRole("img", { name: "the plot" });
    expect(image.getAttribute("src")).toBe("data:image/png;base64,iVBORw==");
    expect(actions.readEmbedFile).toHaveBeenCalledWith("/w/out/plot.png");
    // It is headed by what the answer calls it, its path in the tooltip.
    expect(screen.getByRole("button", { name: "the plot" })).toHaveAttribute(
      "title",
      "out/plot.png をエディタで開く",
    );
    // A picture has no source to toggle to.
    expect(screen.queryByRole("button", { name: "ソースを表示" })).toBeNull();
  });

  it("draws a text file as its kind, the path in the header opening it", async () => {
    const actions = filesAt({
      "/w/deck.md": file("---\nmarp: true\n---\n# One\n"),
      "/w/arch.svg": file(SVG("A")),
      "/w/notes.md": file("# Notes\n\nSee ![](arch.svg)\n"),
    });
    draw("![](deck.md)\n\n![](arch.svg)\n\n![](notes.md)\n", actions);
    expect(
      await screen.findByRole("img", { name: "スライド 1 / 1" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("img", { name: "SVG 画像" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Notes" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "arch.svg" }));
    expect(actions.openFile).toHaveBeenCalledWith("/w/arch.svg", undefined);
    // The source of an embedded file is a toggle away, as a fence's is.
    expect(screen.getAllByRole("button", { name: "ソースを表示" }).length).toBe(
      3,
    );
  });

  it("says, quietly, when it is not there or not a kind DevHub draws", async () => {
    const actions = filesAt({});
    draw("![](out/gone.png)\n\n![](data.csv)\n", actions);
    expect(await screen.findByText(/がありません/)).toHaveTextContent(
      "埋め込みなし: ファイル out/gone.png がありません。",
    );
    expect(
      screen.getByText(/描画できる種類のファイルではありません/),
    ).toHaveTextContent("data.csv");
    // A kind it does not draw is not even asked for.
    expect(actions.readEmbedFile).not.toHaveBeenCalledWith(
      expect.stringContaining("data.csv"),
    );
  });

  it("is drawn once it is there: named before it was written, or written anew", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const files: Record<string, EmbedFileWire> = {};
    draw("![](arch.svg)\n", filesAt(files));
    const look = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(EMBED_POLL_MS + 10);
      });
    await screen.findByText(/がありません/);
    files["/w/arch.svg"] = file(SVG("one"), "1");
    await look();
    expect(await screen.findByRole("img", { name: "SVG 画像" })).toBeVisible();
    delete files["/w/arch.svg"];
    await look();
    expect(await screen.findByText(/がありません/)).toBeVisible();
    files["/w/arch.svg"] = file(SVG("two"), "2");
    await look();
    expect(await screen.findByRole("img", { name: "SVG 画像" })).toBeVisible();
  });

  it("is drawn again when the file changes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const files = { "/w/arch.svg": file(SVG("before"), "1") };
    const actions = filesAt(files);
    draw("![](arch.svg)\n", actions);
    const first = await screen.findByRole("img", { name: "SVG 画像" });
    expect(decodeURIComponent(first.getAttribute("src")!)).toContain("before");
    files["/w/arch.svg"] = file(SVG("after"), "2");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EMBED_POLL_MS + 10);
    });
    await waitFor(() =>
      expect(
        decodeURIComponent(
          screen.getByRole("img", { name: "SVG 画像" }).getAttribute("src")!,
        ),
      ).toContain("after"),
    );
  });

  it("stays as drawn once its files can no longer be read, and one not drawn yet says why", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const drawn = filesAt({ "/w/arch.svg": file(SVG("drawn"), "1") });
    // The second file's bytes never arrive.
    const read = drawn.readEmbedFile;
    const live: FakeActions = {
      ...drawn,
      resolvePaths: (_cwd, paths) =>
        Promise.resolve(paths.map((path) => `/w/${path}`)),
      readEmbedFile: (path) =>
        path === "/w/late.svg" ? new Promise(() => undefined) : read(path),
    };
    const page = (actions: FakeActions) => (
      <ConversationActionsProvider value={actions}>
        <Markdown
          source={"![](arch.svg)\n\n![](late.svg)\n"}
          streaming={false}
        />
      </ConversationActionsProvider>
    );
    const { rerender } = render(page(live));
    await screen.findByRole("img", { name: "SVG 画像" });

    rerender(page({ ...live, filesGone: "このファイルは読めません。" }));
    expect(screen.getByRole("img", { name: "SVG 画像" })).toBeInTheDocument();
    expect(screen.getByText(/このファイルは読めません/)).toHaveTextContent(
      "埋め込みなし: late.svg — このファイルは読めません。",
    );
    // Nobody is left to say whether it changed.
    vi.mocked(drawn.embedSignature).mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EMBED_POLL_MS * 2);
    });
    expect(drawn.embedSignature).not.toHaveBeenCalled();
  });

  it("is a link to the file inside a line of text when there is no picture to draw", async () => {
    draw("See ![the plot](out/plot.png) here.\n", filesAt({}));
    expect(
      await screen.findByRole("link", { name: "the plot" }),
    ).toBeInTheDocument();
    draw("See ![notes](out/notes.md) here.\n", filesAt({}));
    expect(screen.getByRole("link", { name: "notes" })).toBeInTheDocument();
  });

  it("draws a picture inside a line of text in place", async () => {
    draw(
      "See ![the plot](out/plot.png) here.\n",
      filesAt({ "/w/out/plot.png": file(new Uint8Array([137, 80, 78, 71])) }),
    );
    const image = await screen.findByRole("img", { name: "the plot" });
    // In its box, which was there while the file was read.
    expect(image.parentElement).toHaveClass(
      "conversation-inline-image",
      "conversation-picture-box",
    );
    expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,/u);
  });

  it("draws screenshots and SVGs inside a table's cells, and opens one large", async () => {
    draw(
      [
        "| 画面 | 図 |",
        "|---|---|",
        "| ![旧](out/old.png) | ![流れ](/abs/flow.svg) |",
        "",
      ].join("\n"),
      filesAt({
        "/w/out/old.png": file(new Uint8Array([137, 80, 78, 71])),
        "/abs/flow.svg": file(SVG("flow")),
      }),
    );
    const old = await screen.findByRole("img", { name: "旧" });
    const flow = await screen.findByRole("img", { name: "流れ" });
    expect(old.closest("td")).not.toBeNull();
    expect(flow.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/u);
    fireEvent.click(old);
    expect(screen.getByRole("dialog", { name: "旧" })).toBeInTheDocument();
  });
});
