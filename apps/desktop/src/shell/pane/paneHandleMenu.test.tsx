// @vitest-environment jsdom

/** A right-click on a pane's handle: what its page can be asked for from there. */

import { nextMoment } from "../../model/waiting.testKit";
import { anAgentId, aPaneId } from "../../model/ids.testKit";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  groupAgentItem,
  type RowMenuItem,
} from "../components/sidebar/rowMenu";
import { PaneHandle } from "./PaneHandle";
import { shellBridgeOf } from "../bridge.testKit.js";

afterEach(() => {
  cleanup();
  delete (window as { devhub?: unknown }).devhub;
});

function handle(menu?: readonly RowMenuItem[]) {
  const { container } = render(
    <PaneHandle
      paneId={aPaneId("p1")}
      style={{}}
      near
      beneath={undefined}
      shared={false}
      zoomed={false}
      broadcast={false}
      locked={false}
      bound={false}
      dragged={false}
      act={() => undefined}
      {...(menu === undefined ? {} : { menu })}
    />,
  );
  return container.querySelector(".pane-handle")!;
}

describe("the pane handle's menu", () => {
  it("asks main whom an Agent's pane is put together with as a group, and says a refusal", async () => {
    const refusal = new Error("one Agent only");
    const failed = vi.fn();
    const showContextMenu = vi.fn(() => Promise.resolve("group"));
    const chooseGrouping = vi.fn(() => Promise.reject(refusal));
    window.devhub = shellBridgeOf({
      showContextMenu,
      chooseGrouping,
    });
    const drawn = handle([groupAgentItem(anAgentId("a-1"), failed)]);
    await act(async () => {
      fireEvent.contextMenu(drawn, {
        clientX: 12,
        clientY: 34,
      });
      await nextMoment();
    });
    expect(showContextMenu).toHaveBeenCalledWith({
      items: [{ id: "group", label: "グループにする…" }],
      at: { x: 12, y: 34 },
    });
    expect(chooseGrouping).toHaveBeenCalledWith("a-1");
    expect(failed).toHaveBeenCalledWith(refusal);
  });

  it("is none on a page with nothing to ask", () => {
    const showContextMenu = vi.fn();
    window.devhub = shellBridgeOf({ showContextMenu });
    fireEvent.contextMenu(handle());
    expect(showContextMenu).not.toHaveBeenCalled();
  });
});
