// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useKeptScroll } from "./useKeptScroll";

afterEach(cleanup);

function List({ presentation }: { readonly presentation: string }) {
  const region = useRef<HTMLDivElement>(null);
  useKeptScroll(region, presentation);
  return <div ref={region} data-testid="region" />;
}

/** The list as the browser lays it: `reach` is how far it can scroll. */
function laid(element: HTMLElement, reach: number) {
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    value: 100,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 100 + reach,
  });
  // What the browser does to an offset past what the list allows.
  if (element.scrollTop > reach) {
    element.scrollTop = reach;
    fireEvent.scroll(element);
  }
}

describe("the Sidebar's scroll, kept across the rail and the card (statiolake/project-items#230)", () => {
  it("is where the person left it in the card after the card retracts and comes back", () => {
    const view = render(<List presentation="column" />);
    const region = view.getByTestId("region");
    laid(region, 400);
    region.scrollTop = 300;
    fireEvent.scroll(region);
    // The rail allows less: the browser cuts the offset.
    laid(region, 120);
    view.rerender(<List presentation="rail" />);
    expect(region.scrollTop).toBe(120);
    // The card again: back where it was, not where the rail left it.
    laid(region, 400);
    view.rerender(<List presentation="column" />);
    expect(region.scrollTop).toBe(300);
  });

  it("is where the person scrolled the rail to when the card grows out of it", () => {
    const view = render(<List presentation="rail" />);
    const region = view.getByTestId("region");
    laid(region, 400);
    region.scrollTop = 250;
    fireEvent.scroll(region);
    // The card allows less, then the rail again.
    laid(region, 200);
    view.rerender(<List presentation="column" />);
    expect(region.scrollTop).toBe(200);
    laid(region, 400);
    view.rerender(<List presentation="rail" />);
    expect(region.scrollTop).toBe(250);
  });

  it("takes a scroll made in the shorter presentation as the new place", () => {
    const view = render(<List presentation="column" />);
    const region = view.getByTestId("region");
    laid(region, 400);
    region.scrollTop = 300;
    fireEvent.scroll(region);
    laid(region, 120);
    view.rerender(<List presentation="rail" />);
    region.scrollTop = 40;
    fireEvent.scroll(region);
    laid(region, 400);
    view.rerender(<List presentation="column" />);
    expect(region.scrollTop).toBe(40);
  });
});
