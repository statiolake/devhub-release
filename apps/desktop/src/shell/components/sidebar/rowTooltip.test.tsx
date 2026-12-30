// @vitest-environment jsdom

/**
 * What a row owns of its tooltip. Which side it lands on, whether it flips and
 * whether it is clamped are `windowLayout.ts`'s, and tested there.
 */

import { aNumberedWorkspaceId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RowTooltip } from "./RowTooltip";
import type { TooltipRequest } from "../../tooltip/tooltipState";
import type { LayoutRect } from "../../../model/geometry";

const LOOKED_AT = aNumberedWorkspaceId(1);

/** Everything the Sidebar asked of the window's one tooltip, in order. */
type Asked = TooltipRequest | "hide" | "release";
const sent = vi.hoisted(() => [] as unknown[]) as Asked[];

vi.mock("../../tooltip/tooltipState", () => ({
  showTooltip: (request: unknown) => sent.push(request as TooltipRequest),
  hideTooltip: () => sent.push("hide"),
  releaseTooltip: () => sent.push("release"),
}));

/** Under the title band. */
const COLUMN: LayoutRect = { x: 0, y: 38, width: 248, height: 862 };
const RAIL: LayoutRect = { x: 0, y: 38, width: 76, height: 862 };

let area: LayoutRect = COLUMN;

/** jsdom lays nothing out, so a box says where it is. */
function boxAt(rect: LayoutRect): DOMRect {
  return {
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
    width: rect.width,
    height: rect.height,
    x: rect.x,
    y: rect.y,
  } as DOMRect;
}

/**
 * At a place in the Sidebar region's own pixels, which the window's client box
 * puts at the region's place plus that.
 */
function inColumn(left: number, top: number, width: number, height: number) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    node.getBoundingClientRect = () =>
      boxAt({ x: area.x + left, y: area.y + top, width, height });
  };
}

function SidebarRegion({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-region-key="sidebar"
      ref={(node) => {
        if (!node) return;
        node.getBoundingClientRect = () => boxAt(area);
      }}
    >
      {children}
    </div>
  );
}

const FACTS = [
  { text: "widget", style: "name" },
  { text: "/projects/widget", style: "muted" },
  { icon: "branch", text: "main", style: "muted" },
];

function Row({
  top,
  height = 24,
}: {
  readonly top: number;
  readonly height?: number;
}) {
  return (
    <button
      type="button"
      data-tooltip-lines={JSON.stringify(FACTS)}
      ref={inColumn(8, top, 32, height)}
    >
      widget
    </button>
  );
}

function mount(top: number) {
  return render(
    <>
      <SidebarRegion>
        <Row top={top} />
      </SidebarRegion>
      <RowTooltip />
    </>,
  );
}

function hover(row: HTMLElement) {
  fireEvent.pointerOver(row);
  act(() => {
    vi.advanceTimersByTime(0);
  });
}

function raised(): TooltipRequest {
  const last = sent.at(-1);
  if (last === undefined || typeof last === "string")
    throw new Error("no tooltip was asked for");
  return last;
}

function requests(): TooltipRequest[] {
  return sent.filter(
    (entry): entry is TooltipRequest => typeof entry !== "string",
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  area = COLUMN;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the Sidebar's tooltips", () => {
  it("asks as soon as the pointer is on the row", () => {
    mount(100);
    hover(screen.getByRole("button"));
    expect(raised().lines).toEqual(FACTS);
  });

  it("asks nothing for a row the pointer arrived on as the overlay moved", () => {
    let generation = 0;
    render(
      <>
        <SidebarRegion>
          <Row top={100} />
        </SidebarRegion>
        <RowTooltip generation={() => generation} />
      </>,
    );
    const row = screen.getByRole("button");
    fireEvent.pointerOver(row);
    // The same pointer move opened the floating Sidebar under it.
    generation += 1;
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(requests()).toEqual([]);
  });

  it("asks for nothing for a row the pointer only crossed", () => {
    mount(100);
    const row = screen.getByRole("button");
    fireEvent.pointerOver(row);
    fireEvent.pointerOut(row);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(requests()).toEqual([]);
  });

  it("asks at once for the keyboard, because a row reached was chosen", () => {
    mount(100);
    fireEvent.focusIn(screen.getByRole("button"));
    expect(raised().lines).toEqual(FACTS);
  });

  /** A control says one thing, as a plain string. */
  it("carries a control's plain tooltip as a single line", () => {
    render(
      <>
        <SidebarRegion>
          <button
            type="button"
            data-tooltip="Create agent"
            ref={inColumn(8, 100, 20, 20)}
          />
        </SidebarRegion>
        <RowTooltip />
      </>,
    );
    hover(screen.getByRole("button"));
    expect(raised().lines).toEqual([{ text: "Create agent" }]);
  });

  it("gives the anchor in the window's coordinates", () => {
    mount(100);
    hover(screen.getByRole("button"));
    expect(raised().anchor).toEqual({
      x: 0 + 8,
      y: 38 + 100,
      width: 32,
      height: 24,
    });
  });

  it("moves the anchor when the window moves the column", () => {
    mount(100);
    area = { ...COLUMN, y: 0 };
    hover(screen.getByRole("button"));
    expect(raised().anchor.y).toBe(100);
  });

  it("asks for nothing for an element in another region", () => {
    render(
      <>
        <div data-region-key="conversations">
          <Row top={100} />
        </div>
        <RowTooltip />
      </>,
    );
    hover(screen.getByRole("button"));
    expect(requests()).toEqual([]);
  });

  it("asks for the same thing on the rail as in the expanded column", () => {
    mount(100);
    area = RAIL;
    hover(screen.getByRole("button"));
    const onTheRail = raised();
    cleanup();
    sent.length = 0;
    mount(100);
    hover(screen.getByRole("button"));
    expect(raised()).toEqual(onTheRail);
    expect(onTheRail.lines).toEqual(FACTS);
  });

  /** A tooltip pointing at the invisible half points at nothing. */
  it("clips the anchor to the column when the row is half scrolled out", () => {
    mount(-10);
    hover(screen.getByRole("button"));
    // The row runs from -10 to 14 in this view.
    expect(raised().anchor.y).toBe(COLUMN.y);
    expect(raised().anchor.height).toBe(14);
  });

  it("asks for nothing for a row scrolled entirely out of the column", () => {
    mount(-40);
    hover(screen.getByRole("button"));
    expect(requests()).toEqual([]);
  });

  it("releases on the pointer's leave and hides on the keyboard's", () => {
    mount(100);
    const row = screen.getByRole("button");
    hover(row);
    fireEvent.pointerOut(row);
    expect(sent.at(-1)).toBe("release");

    fireEvent.focusIn(row);
    expect(sent.at(-1)).not.toBe("release");
    fireEvent.focusOut(row);
    expect(sent.at(-1)).toBe("hide");
  });

  it.each(["scroll", "resize", "blur"] as const)(
    "takes it down on %s, which moves the row from under it",
    (event) => {
      mount(100);
      hover(screen.getByRole("button"));
      fireEvent(window, new Event(event));
      expect(sent.at(-1)).toBe("hide");
    },
  );

  it("takes it down when the Sidebar itself goes away", () => {
    const view = mount(100);
    hover(screen.getByRole("button"));
    view.unmount();
    expect(sent.at(-1)).toBe("hide");
  });

  it("replaces the tooltip that is up when the pointer moves to another row", () => {
    mount(100);
    const row = screen.getByRole("button");
    hover(row);
    const first = sent.length;
    fireEvent.pointerOut(row);
    hover(row);
    expect(sent.length).toBeGreaterThan(first);
    expect(raised().lines).toEqual(FACTS);
  });

  function mountWorkspace(lines: readonly unknown[], onLook: () => void) {
    return (
      <>
        <SidebarRegion>
          <button
            type="button"
            data-tooltip-lines={JSON.stringify(lines)}
            data-tooltip-workspace={LOOKED_AT}
            ref={inColumn(8, 100, 32, 24)}
          >
            widget
          </button>
        </SidebarRegion>
        <RowTooltip onLook={onLook} />
      </>
    );
  }

  it("says a Workspace is looked at once the pointer rests on its row, not as it crosses", () => {
    const onLook = vi.fn();
    render(mountWorkspace(FACTS, onLook));
    const row = screen.getByRole("button");
    hover(row);
    fireEvent.pointerOut(row);
    vi.advanceTimersByTime(1_000);
    expect(onLook).not.toHaveBeenCalled();
    hover(row);
    vi.advanceTimersByTime(1_000);
    expect(onLook).toHaveBeenCalledExactlyOnceWith(LOOKED_AT);
  });

  it("follows its row while it is up: what was read again is said as it comes", () => {
    const view = render(mountWorkspace(FACTS, () => undefined));
    hover(screen.getByRole("button"));
    const after = [...FACTS, { text: "#7" }];
    view.rerender(mountWorkspace(after, () => undefined));
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(raised().lines).toEqual(after);
    const asked = sent.length;
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(sent).toHaveLength(asked);
  });

  it("anchors level with the row the element is in", () => {
    render(
      <>
        <SidebarRegion>
          <div className="sidebar-row" ref={inColumn(0, 100, 240, 26)}>
            <button
              type="button"
              data-tooltip="Issue #128"
              ref={inColumn(150, 103, 20, 20)}
            >
              mark
            </button>
          </div>
        </SidebarRegion>
        <RowTooltip />
      </>,
    );
    hover(screen.getByRole("button"));
    expect(raised().anchor).toEqual({
      x: 150,
      y: COLUMN.y + 100,
      width: 20,
      height: 26,
    });
  });
});
