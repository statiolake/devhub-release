// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationActionsProvider } from "./ConversationContext";
import { Markdown } from "./Markdown";
import { fakeActions } from "./surfaceTestKit";
import { closeTopLightbox, reportLightboxes } from "./lightboxLayer";
import { ImageStrip } from "./EntryParts";
import { readFileSync } from "node:fs";

afterEach(cleanup);

function draw(source: string) {
  return render(
    <ConversationActionsProvider value={fakeActions()}>
      <Markdown source={source} streaming={false} />
    </ConversationActionsProvider>,
  );
}

const SVG =
  '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>\n```\n';

describe("a drawing opened large", () => {
  it("opens on a click on the picture, fitted, and closes on Esc", () => {
    draw(SVG);
    const enlarge = screen.getByRole("button", { name: "拡大" });
    enlarge.focus();
    fireEvent.click(screen.getByRole("img", { name: "SVG 画像" }));
    const dialog = screen.getByRole("dialog", { name: "SVG 画像" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveFocus();
    // Outside the transcript, over the page.
    expect(dialog.closest(".conversation-markdown")).toBeNull();
    const large = within(dialog).getByRole("img", { name: "SVG 画像" });
    expect(large.getAttribute("style")).toMatch(/width: min\(/);
    // A click shows it at its own size, and again fits it.
    fireEvent.click(large);
    expect(large.getAttribute("style") ?? "").toBe("");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(enlarge).toHaveFocus();
  });

  it("is drawn over every region of the window while it is open", () => {
    draw(SVG);
    const enlarge = screen.getByRole("button", { name: "拡大" });
    enlarge.focus();
    fireEvent.click(enlarge);
    // Its backdrop is fixed to the window, in the float layer at the sheet
    // tier (`window/floats.ts`): so it paints over every region, and the
    // browsers' pages are stills while it is open.
    const backdrop = document.querySelector(".conversation-lightbox")!;
    expect(backdrop).toContainElement(screen.getByRole("dialog"));
    expect(backdrop.parentElement).toBe(document.getElementById("floats"));
    const css = readFileSync("src/shell/conversation/conversation.css", "utf8");
    const rule = /\n\.conversation-lightbox\s*\{[^}]*\}/u.exec(css)![0];
    expect(rule).toMatch(/position:\s*fixed;/u);
    const tier = /:where\(#floats\) \.conversation-lightbox\s*\{[^}]*\}/u.exec(
      css,
    )![0];
    expect(tier).toMatch(/z-index:\s*var\(--z-sheet\);/u);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Esc closed it, and the keyboard is back where it was.
    expect(enlarge).toHaveFocus();
  });

  it("opens from the header's button, and closes outside or on Close", () => {
    const { container } = draw(SVG);
    fireEvent.click(screen.getByRole("button", { name: "拡大" }));
    const backdrop = document.querySelector(".conversation-lightbox")!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(container).getByRole("button", { name: "拡大" }));
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is the same sandboxed frame for a page, large", () => {
    draw("```html\n<h1>Report</h1>\n```\n");
    fireEvent.click(screen.getByRole("button", { name: "拡大" }));
    const dialog = screen.getByRole("dialog", { name: "HTML プレビュー" });
    const frame = dialog.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame).toHaveClass("conversation-lightbox-page");
  });

  it("is the slide viewer for a deck, ←/→ still flipping", async () => {
    draw("```marp\n# One\n\n---\n\n# Two\n```\n");
    fireEvent.click(await screen.findByRole("img", { name: "スライド 1 / 2" }));
    const dialog = screen.getByRole("dialog", { name: "スライド、1 / 2" });
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(
      within(screen.getByRole("dialog")).getByRole("img", {
        name: "スライド 2 / 2",
      }),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    // The deck in the answer is on the slide the viewer was left on.
    expect(
      screen.getByRole("img", { name: "スライド 2 / 2" }),
    ).toBeInTheDocument();
  });
});

describe("a picture opened from its thumbnail", () => {
  const png = (label: string) => ({
    mediaType: "image/png",
    label,
    source: { kind: "data" as const, base64: "iVBORw0KGgo=" },
  });
  const strip = () =>
    render(
      <ConversationActionsProvider value={fakeActions()}>
        <ImageStrip
          images={[png("a.png"), png("b.png"), png("c.png")]}
          captions={[undefined, "二枚目", undefined]}
        />
      </ConversationActionsProvider>,
    );
  const thumb = (name: string) =>
    screen.getByRole("button", { name: `${name} を開く` });

  it("opens in a lightbox, never inline, and closes by Esc, the close button or the backdrop, the focus back on it", () => {
    strip();
    const before = document.querySelectorAll(".conversation-image").length;
    for (const close of ["escape", "button", "backdrop"] as const) {
      thumb("二枚目").focus();
      fireEvent.click(thumb("二枚目"));
      const dialog = screen.getByRole("dialog", { name: "二枚目" });
      expect(dialog).toHaveFocus();
      // Over the page, not in the row: the row is as it was.
      expect(dialog.closest(".conversation-images")).toBeNull();
      expect(document.querySelectorAll(".conversation-image")).toHaveLength(
        before,
      );
      if (close === "escape") fireEvent.keyDown(dialog, { key: "Escape" });
      else if (close === "button")
        fireEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
      else {
        const backdrop = document.querySelector(".conversation-lightbox")!;
        fireEvent.mouseDown(backdrop);
        fireEvent.click(backdrop);
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(thumb("二枚目")).toHaveFocus();
      // The thumbnail is its size again: nothing was enlarged in place.
      expect(thumb("二枚目").querySelector("img")).not.toBeNull();
    }
  });

  it("steps through the row with ←/→, saying where it is", () => {
    strip();
    fireEvent.click(thumb("a.png"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("a.png");
    expect(dialog).toHaveTextContent("1 / 3");
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(dialog).toHaveAccessibleName("二枚目");
    expect(dialog).toHaveTextContent("2 / 3");
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(dialog).toHaveAccessibleName("c.png");
    expect(dialog).toHaveTextContent("3 / 3");
  });

  it("holds the page behind it still: its overlay and stage contain their scroll", () => {
    const css = readFileSync("src/shell/conversation/conversation.css", "utf8");
    for (const selector of [
      ".conversation-lightbox",
      ".conversation-lightbox-stage",
    ]) {
      const body = new RegExp(
        `\\n${selector.replace(/\./gu, "\\.")} \\{([^}]*)\\}`,
        "u",
      ).exec(css)?.[1];
      expect(body, selector).toMatch(/overscroll-behavior: contain;/u);
    }
  });
});

describe("a picture opened large, and the window's Back", () => {
  const png = (label: string) => ({
    mediaType: "image/png",
    label,
    source: { kind: "data" as const, base64: "iVBORw0KGgo=" },
  });

  it("fills the window, past its own size, keeping its shape", () => {
    render(
      <ConversationActionsProvider value={fakeActions()}>
        <ImageStrip images={[png("small.png")]} />
      </ConversationActionsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "small.png を開く" }));
    const large = within(screen.getByRole("dialog")).getByRole("img");
    // A 40×20 picture, as decoded.
    Object.defineProperty(large, "naturalWidth", { value: 40 });
    Object.defineProperty(large, "naturalHeight", { value: 20 });
    fireEvent.load(large);
    // Its width the window's, or the window's height at its shape (2:1):
    // whichever is less, past its own 40px.
    // (jsdom reorders the calc() terms it keeps.)
    const style = large.getAttribute("style") ?? "";
    expect(style).toMatch(/^width: min\(/u);
    expect(style).toMatch(/100vw - 64px/u);
    expect(style).toMatch(/2 \* \(100vh - 64px\)|\(100vh - 64px\) \* 2/u);
  });

  it("is closed by Back or Forward, and only it: the page under it stays as it was", async () => {
    const told: boolean[] = [];
    let close: (() => void) | undefined;
    const stop = reportLightboxes({
      lightboxOpen: (open) => {
        told.push(open);
        return Promise.resolve();
      },
      onCloseLightbox: (listener) => {
        close = listener;
        return () => {
          close = undefined;
        };
      },
    });
    render(
      <ConversationActionsProvider value={fakeActions()}>
        <section aria-label="popover">
          <ImageStrip images={[png("a.png"), png("b.png")]} />
        </section>
      </ConversationActionsProvider>,
    );
    screen.getByRole("button", { name: "a.png を開く" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "a.png を開く" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(told).toEqual([true]);
    // Main sends the close in place of the move.
    act(() => {
      close!();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "popover" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "a.png を開く" })).toHaveFocus();
    expect(told).toEqual([true, false]);
    // Nothing open: nothing to close, and the move is the history's.
    expect(closeTopLightbox()).toBe(false);
    stop();
  });
});
