// @vitest-environment jsdom

/** A component that throws while rendering (`PageBoundary.tsx`). */

import { hushed } from "../model/console.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageBoundary } from "./PageBoundary";
import { reloadPage } from "./pageReload";
import { shellBridgeOf } from "./bridge.testKit.js";

vi.mock("./pageReload", () => ({ reloadPage: vi.fn() }));

const raiseFailure = vi.fn();

window.devhub = shellBridgeOf({ raiseFailure });

function Breaks(): never {
  throw new Error("the sidebar could not be drawn");
}

const brokenPage = () =>
  render(
    <PageBoundary>
      <Breaks />
    </PageBoundary>,
  );

afterEach(() => {
  cleanup();
  raiseFailure.mockClear();
  vi.mocked(reloadPage).mockClear();
});

describe("a component that threw while rendering", () => {
  it("leaves the page saying what happened rather than saying nothing", () => {
    // React logs the error itself.
    const heard = hushed("error");
    brokenPage();
    // The thrown words go to the log alone.
    const logged = heard.mock.calls.map((call) => String(call[0])).join("\n");

    expect(screen.getByLabelText("エラー表示")).toHaveTextContent(
      "このページでエラーが発生しました。",
    );
    expect(logged).toContain("the sidebar could not be drawn");
  });

  it("calls an internal error what it is, not the native shell going away", () => {
    hushed("error");
    brokenPage();

    const surface = screen.getByLabelText("エラー表示");
    expect(surface).toHaveTextContent("このページでエラーが発生しました。");
    expect(surface).not.toHaveTextContent("native app shell is unavailable");
  });

  it("tells main, because a page that has stopped keeps no record", () => {
    hushed("error");
    brokenPage();

    expect(raiseFailure).toHaveBeenCalledTimes(1);
    const raised = raiseFailure.mock.calls[0]?.[0] as {
      detail?: string;
      technical?: string;
    };
    expect(raised.detail).toContain("the sidebar could not be drawn");
    // The component stack.
    expect(raised.technical).toContain("Breaks");
  });
  it("offers the way back: loading the page again, the same on every page", () => {
    hushed("error");
    brokenPage();

    expect(reloadPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });
});

describe("a page that is working", () => {
  it("is left entirely alone", () => {
    render(
      <PageBoundary>
        <p>the sidebar</p>
      </PageBoundary>,
    );

    expect(screen.getByText("the sidebar")).toBeInTheDocument();
    expect(raiseFailure).not.toHaveBeenCalled();
  });
});
