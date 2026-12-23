// @vitest-environment jsdom

/**
 * The Sidebar decides when a tooltip appears; it does not decide where.
 *
 * It drew its own once, and could not draw the one that mattered: a box
 * inside the Sidebar's column is clipped by the column, and the row that most
 * needs a tooltip is the glyph on a collapsed rail. The box is drawn over the
 * whole window now (`tooltip/TooltipApp.tsx`).
 *
 * So what is pinned here is what the row still owns. **When**: at once, for
 * the pointer and the keyboard alike. **One for the whole tree.** **What it
 * says**, with the row's own lines. And the anchor in the *window's*
 * coordinates — the row's client box, every region being one document —
 * clipped to the Sidebar's region.
 *
 * There is deliberately no assertion here about which side the tooltip lands
 * on, or whether it flips, or whether it is clamped. Those are
 * `windowLayout.ts`'s and are tested there.
 */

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

/**
 * Everything the Sidebar asked the window's one tooltip for, in order.
 *
 * Three things and not two, which is the point of the distinction: a request
 * for a tooltip, an *order* to take it down, and a *release* — the pointer
 * left the row, which may be for the box itself (`tooltipState.ts` holds it
 * for a grace).
 */
type Asked = TooltipRequest | "hide" | "release";
const sent = vi.hoisted(() => [] as unknown[]) as Asked[];

vi.mock("../../tooltip/tooltipState", () => ({
  showTooltip: (request: unknown) => sent.push(request as TooltipRequest),
  hideTooltip: () => sent.push("hide"),
  releaseTooltip: () => sent.push("release"),
}));

/** The expanded column, as the window lays it out: under the title band. */
const COLUMN: LayoutRect = { x: 0, y: 38, width: 248, height: 862 };
/** The collapsed rail with no title bar: the traffic lights' span. */
const RAIL: LayoutRect = { x: 0, y: 38, width: 76, height: 862 };

/** Where the Sidebar's region is in the window. */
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
 * Inside the column: a box at a place in the Sidebar region's own pixels,
 * which the window's client box puts at the region's place plus that.
 */
function inColumn(left: number, top: number, width: number, height: number) {
  return (node: HTMLElement | null) => {
    if (!node) return;
    node.getBoundingClientRect = () =>
      boxAt({ x: area.x + left, y: area.y + top, width, height });
  };
}

/** The Sidebar's region of the window's document. */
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

/** The facts a row carries, as `rowDescription.ts` composes them. */
const FACTS = [
  { text: "widget", style: "name" },
  { text: "/projects/widget", style: "muted" },
  { icon: "branch", text: "main", style: "muted" },
];

/** A row, at a place in the column. */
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

/** The window lays the Sidebar out here. */
function layOut(next: LayoutRect) {
  area = next;
}

/** The pointer arrives on the row and rests there long enough. */
function hover(row: HTMLElement) {
  fireEvent.pointerOver(row);
  act(() => {
    vi.advanceTimersByTime(0);
  });
}

/** The last thing asked for, which must be a request rather than a hide. */
function raised(): TooltipRequest {
  const last = sent.at(-1);
  if (last === undefined || typeof last === "string")
    throw new Error("no tooltip was asked for");
  return last;
}

/** Only the tooltips that were asked for: no hides, no releases. */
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
  /**
   * No rest any more: the person asked for tooltips at once. It is still a
   * timer of nothing rather than a call, so the request comes on the next
   * turn of the event loop — after the floating Sidebar has opened, which is
   * what `generation` reads.
   */
  it("asks as soon as the pointer is on the row", () => {
    mount(100);
    layOut(COLUMN);
    const row = screen.getByRole("button");
    fireEvent.pointerOver(row);
    act(() => {
      vi.advanceTimersByTime(0);
    });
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
    layOut(COLUMN);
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
    layOut(COLUMN);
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
    layOut(COLUMN);
    fireEvent.focusIn(screen.getByRole("button"));
    expect(raised().lines).toEqual(FACTS);
  });

  it("says the row's facts, each one as the row composed it", () => {
    mount(100);
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    expect(raised().lines).toEqual(FACTS);
  });

  /**
   * The other kind of thing with a tooltip: a control, which says one thing
   * and carries it as a plain string. It arrives as one line with no mark, so
   * the page that draws it has one shape to draw and not two.
   */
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
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    expect(raised().lines).toEqual([{ text: "Create agent" }]);
  });

  /**
   * The one number the row has to get right: its box in the window, which
   * is its client box — every region is one document.
   */
  it("gives the anchor in the window's coordinates", () => {
    mount(100);
    layOut(COLUMN);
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
    layOut({ ...COLUMN, y: 0 });
    hover(screen.getByRole("button"));
    expect(raised().anchor.y).toBe(100);
  });

  /**
   * A row's tooltip is about the Sidebar's rows only: an element carrying
   * one in another region of the document raises nothing from here.
   */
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

  /**
   * The rail is the row this whole change exists for: it used to get nothing,
   * because a tooltip drawn in a 40px column is a ribbon.
   *
   * The request it sends is the same request the expanded column sends. There
   * is no side on it any more — a tooltip is beside its row wherever the row
   * is, and where "beside" lands is the owner's (`tooltipRect`) — so the two
   * states cannot come to ask for different things.
   */
  it("asks for the same thing on the rail as in the expanded column", () => {
    mount(100);
    layOut(RAIL);
    hover(screen.getByRole("button"));
    const onTheRail = raised();
    cleanup();
    sent.length = 0;
    mount(100);
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    expect(raised()).toEqual(onTheRail);
    expect(onTheRail.lines).toEqual(FACTS);
  });

  /**
   * A row scrolled half out of the column has half a row on screen, and a
   * tooltip pointing at the invisible half points at nothing.
   */
  it("clips the anchor to the column when the row is half scrolled out", () => {
    mount(-10);
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    // The row runs from -10 to 14 in this view; only the lower part is in it.
    expect(raised().anchor.y).toBe(COLUMN.y);
    expect(raised().anchor.height).toBe(14);
  });

  it("asks for nothing for a row scrolled entirely out of the column", () => {
    mount(-40);
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    expect(requests()).toEqual([]);
  });

  /**
   * The leave the pointer makes is a *request*, and the leave the keyboard
   * makes is not.
   *
   * The pointer may have left the row for the tooltip — the box is two pixels
   * away, it holds the links to the pages the row's facts name, and a
   * `pointerout` in this document looks exactly the same either way. So main
   * decides, after a grace, with the tooltip page's own report of where the
   * pointer is. The keyboard cannot be in two views at once: a row that lost
   * focus is a row nobody is on, and there is nothing to find out.
   */
  it("releases on the pointer's leave and hides on the keyboard's", () => {
    mount(100);
    layOut(COLUMN);
    const row = screen.getByRole("button");
    hover(row);
    fireEvent.pointerOut(row);
    expect(sent.at(-1)).toBe("release");

    fireEvent.focusIn(row);
    expect(sent.at(-1)).not.toBe("release");
    fireEvent.focusOut(row);
    expect(sent.at(-1)).toBe("hide");
  });

  /**
   * Anything that moves the row out from under the tooltip takes it down:
   * the tooltip is drawn at the window's top tier, not inside the region
   * that raised it, so it is not scrolled or resized away with the row.
   */
  it.each(["scroll", "resize", "blur"] as const)(
    "takes it down on %s, which moves the row from under it",
    (event) => {
      mount(100);
      layOut(COLUMN);
      hover(screen.getByRole("button"));
      fireEvent(window, new Event(event));
      expect(sent.at(-1)).toBe("hide");
    },
  );

  /**
   * A tooltip drawn by another view outlives this component otherwise —
   * unmounting takes nothing off the screen, which is the one new way this
   * could leave a sentence standing over the editor with nothing under it.
   */
  it("takes it down when the Sidebar itself goes away", () => {
    const view = mount(100);
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    view.unmount();
    expect(sent.at(-1)).toBe("hide");
  });

  /**
   * One tooltip for the whole tree. The second row replaces the first rather
   * than adding to it — and main could not hold two either, so the rule is
   * kept at both ends.
   */
  it("replaces the tooltip that is up when the pointer moves to another row", () => {
    mount(100);
    layOut(COLUMN);
    const row = screen.getByRole("button");
    hover(row);
    const first = sent.length;
    fireEvent.pointerOut(row);
    hover(row);
    expect(sent.length).toBeGreaterThan(first);
    expect(raised().lines).toEqual(FACTS);
  });

  /** A Workspace's row: what it says, and which Workspace somebody looks at. */
  function mountWorkspace(lines: readonly unknown[], onLook: () => void) {
    return (
      <>
        <SidebarRegion>
          <button
            type="button"
            data-tooltip-lines={JSON.stringify(lines)}
            data-tooltip-workspace="w-1"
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
    layOut(COLUMN);
    const row = screen.getByRole("button");
    hover(row);
    fireEvent.pointerOut(row);
    vi.advanceTimersByTime(1_000);
    expect(onLook).not.toHaveBeenCalled();
    hover(row);
    vi.advanceTimersByTime(1_000);
    expect(onLook).toHaveBeenCalledExactlyOnceWith("w-1");
  });

  it("follows its row while it is up: what was read again is said as it comes", () => {
    const view = render(mountWorkspace(FACTS, () => undefined));
    layOut(COLUMN);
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

  /**
   * An Issue mark or a stop button is a few pixels inside its row; the box
   * the window puts beside the column is level with the *row*.
   */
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
    layOut(COLUMN);
    hover(screen.getByRole("button"));
    expect(raised().anchor).toEqual({
      x: 150,
      y: COLUMN.y + 100,
      width: 20,
      height: 26,
    });
  });
});
