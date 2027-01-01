// @vitest-environment jsdom

import { browserWith } from "../../model/browserChrome.testKit";
import { tabInFront } from "../../model/browserCommands";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextMenu } from "../../ipc/contextMenu";
import type { PageHostBridge } from "../../ipc/contract";
import type { BrowserChromeWire } from "../../ipc/pageHost";
import { BrowserToolbar } from "./BrowserToolbar";
import { PageHostProvider } from "./pageHostBridge";
import { quietBridge } from "../bridge.testKit";

/** The row's room, in its children: jsdom lays nothing out. */
let room = 100;
let asked: ContextMenu | undefined;
let chosen: string | undefined;

beforeEach(() => {
  room = 100;
  asked = undefined;
  chosen = undefined;
  window.devhub = quietBridge({
    showContextMenu: (request: ContextMenu) => {
      asked = request;
      return Promise.resolve(chosen);
    },
  });

  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    () => room,
  );
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
    function (this: Element) {
      return this.children.length;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function draw(
  own: Partial<BrowserChromeWire> = {},
  state: "idle" | "operated" = "idle",
) {
  const ran: string[] = [];
  const browser: BrowserChromeWire = {
    ...browserWith({
      canGoBack: true,
      ...(state === "operated" ? { actor: "調査" } : {}),
    }),
    ...own,
  };
  render(
    <PageHostProvider instance={1} bridge={quietBridge<PageHostBridge>({})}>
      <BrowserToolbar
        browser={browser}
        tab={tabInFront(browser)!}
        act={() => undefined}
        toPage={() => undefined}
        run={(command) => ran.push(command)}
        writeWords={() => undefined}
        state={state}
        inFront
        blankWithKeys={false}
      />
    </PageHostProvider>,
  );
  return ran;
}

const shown = () =>
  screen
    .getAllByRole("button")
    .map((one) => (one.getAttribute("aria-label") ?? "").replace(/ \(.*$/, ""));

describe("a browser's toolbar", () => {
  it("has every button where there is room, and a menu of new tabs alone", () => {
    draw();
    expect(shown()).toEqual([
      "戻る",
      "進む",
      "再読み込み",
      "要素にコメント",
      "システムブラウザで開く",
      "新しいタブ",
      "ほかの新しいタブと操作",
    ]);
  });

  it("loses its lesser buttons one at a time, never the new tab", () => {
    room = 6;
    draw();
    expect(shown()).not.toContain("システムブラウザで開く");
    expect(shown()).toContain("要素にコメント");
    cleanup();
    room = 4;
    draw();
    expect(shown()).toEqual([
      "戻る",
      "再読み込み",
      "新しいタブ",
      "ほかの新しいタブと操作",
    ]);
    cleanup();
    room = 0;
    draw();
    expect(shown()).toEqual(["新しいタブ", "ほかの新しいタブと操作"]);
  });

  it("names the way back from a muted tab in its menu, an Agent at work on it or not", () => {
    for (const state of ["idle", "operated"] as const) {
      draw(
        browserWith({
          sound: "muted",
          ...(state === "operated" ? { actor: "調査" } : {}),
        }),
        state,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "ほかの新しいタブと操作" }),
      );
      expect(
        asked?.items.find(({ id }) => id === "browser_toggle_mute"),
      ).toMatchObject({ label: "タブのミュートを解除" });
      expect(
        asked?.items.find(({ id }) => id === "browser_toggle_mute")?.enabled,
      ).not.toBe(false);
      cleanup();
    }
  });

  it("says who drives it by the button alone, which never leaves", () => {
    room = 0;
    draw({ actor: "調査" } as Partial<BrowserChromeWire>, "operated");
    expect(screen.queryByText("調査 が操作中")).toBeNull();
    const take = screen.getByRole("button", { name: "引き継ぐ" });
    expect(take).toHaveTextContent("");
    expect(take.title).toContain("調査 が操作中");
  });

  it("puts what left in the menu at its end, disabled where it was", async () => {
    room = 0;
    chosen = "browser_open_in_system_browser";
    const ran = draw();
    fireEvent.click(
      screen.getByRole("button", { name: "ほかの新しいタブと操作" }),
    );
    expect(asked?.items.map(({ id }) => id)).toEqual([
      "browser_new_full_session_tab",
      "browser_new_secret_tab",
      "browser_back",
      "browser_forward",
      "browser_reload",
      "browser_pick_element",
      "browser_open_in_system_browser",
      "browser_toggle_mute",
      "browser_clear_site_data",
    ]);
    expect(asked?.items[2]?.separatorBefore).toBe(true);
    expect(
      asked?.items.filter((one) => one.enabled === false).map(({ id }) => id),
    ).toEqual(["browser_forward"]);
    await vi.waitFor(() =>
      expect(ran).toEqual(["browser_open_in_system_browser"]),
    );
  });
});
