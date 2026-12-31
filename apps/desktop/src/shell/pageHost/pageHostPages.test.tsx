// @vitest-environment jsdom

import { CANCELLED } from "../../ipc/quickPick";
import type { ChildIdentity } from "../../model/windowLayout";
import {
  aWorkspaceId,
  aPageId,
  anExtension,
  aPaneId,
} from "../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act as react,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import type { PageHostBridge } from "../../ipc/contract";
import type { QuickPickRequestWire } from "../../ipc/quickPick";
import type { ExtensionHostStateWire } from "../../ipc/extensionHost";
import { ExtensionPageFrame, pageHostSurface } from "./PageHostPages";
import { PageHostProvider, type PageHostRegion } from "./pageHostBridge";
import {
  place,
  registerRegion,
  resetKeyboardForTests,
} from "../window/keyboard";
import { fakeOf } from "../../model/fake.testKit";
import { usePageMarks } from "../pageMarks";
import { StatusPage } from "../statusBar/registry";

let started = 0;
/** Main's word of the UI host, as the area hears it. */
let hostState: (state: ExtensionHostStateWire) => void = () => undefined;

/** The area's half of the window's bridge. */
const BRIDGE = fakeOf<PageHostBridge>("PageHostBridge", {
  onFocusAddress: () => () => undefined,
  startPageHostPages: () => {
    started += 1;
  },
  onExtensionHostState: (listener: typeof hostState) => {
    hostState = listener;
    return () => undefined;
  },
  askPage: () => Promise.resolve(CANCELLED),
  tellPage: () => Promise.resolve(),
  writeClipboard: () => Promise.resolve(),
  frames: {
    register: () => Promise.resolve(),
    unregister: () => undefined,
    onRead: () => () => undefined,
    answer: () => undefined,
  },
});

/** The Workspace's port these tests draw on. */
const AREA: PageHostRegion = { instance: 1, bridge: BRIDGE };

function InArea({ children }: { readonly children: ReactNode }) {
  return (
    <PageHostProvider instance={AREA.instance} bridge={BRIDGE}>
      {children}
    </PageHostProvider>
  );
}

/** Drawn in the area, as the window's document draws it. */
function draw(ui: ReactNode) {
  return render(ui, { wrapper: InArea });
}

beforeAll(() => {
  window.devhub = {};
});
afterEach(cleanup);

describe("an extension's page in a pane", () => {
  it("is open while placed, starting the extension, and closed when its place goes", () => {
    const drawn = draw(
      <ExtensionPageFrame
        repository={anExtension("me/lazy")}
        title="Lazy"
        visible={false}
      />,
    );
    expect(started).toBe(1);
    const page = pageHostSurface(AREA).pages.get("me/lazy");
    expect(page).toBeDefined();
    // Placed, off screen: open, not shown, nothing drawn.
    expect(page?.shown).toBe(false);
    expect(document.querySelector(".page-host-page")).toBeNull();
    drawn.rerender(
      <ExtensionPageFrame
        repository={anExtension("me/lazy")}
        title="Lazy"
        visible
      />,
    );
    expect(page?.shown).toBe(true);
    const host = document.querySelector(".page-host-page");
    expect(host).not.toBeNull();
    // Off screen and back: the same element, so a frame in it is not loaded
    // again.
    drawn.rerender(
      <ExtensionPageFrame
        repository={anExtension("me/lazy")}
        title="Lazy"
        visible={false}
      />,
    );
    expect(page?.shown).toBe(false);
    expect(document.querySelector(".page-host-page")).toBe(host);
    drawn.rerender(
      <ExtensionPageFrame
        repository={anExtension("me/lazy")}
        title="Lazy"
        visible
      />,
    );
    expect(page?.shown).toBe(true);
    expect(document.querySelector(".page-host-page")).toBe(host);
    drawn.unmount();
    expect(pageHostSurface(AREA).pages.has("me/lazy")).toBe(false);
  });

  it("wears its badge under its place's key until its part or its place is gone", () => {
    let marks: ReturnType<typeof usePageMarks> = new Map();
    function Marks() {
      marks = usePageMarks();
      return null;
    }
    const badge = () => marks.get("the-place")?.badge;
    const watching = render(<Marks />);
    const drawn = draw(
      <StatusPage.Provider value="the-place">
        <ExtensionPageFrame
          repository={anExtension("me/worn")}
          title="Worn"
          visible={false}
        />
      </StatusPage.Provider>,
    );
    const page = pageHostSurface(AREA).pages.get("me/worn")!;
    const wear = (text: string | undefined) => {
      react(() => {
        page.setBadge(text);
      });
    };
    wear("3");
    expect(badge()).toBe("3");
    wear(undefined);
    expect(badge()).toBeUndefined();
    wear("<b>x</b>");
    expect(badge()).toBe("<b>x</b>");
    react(() => {
      page.failed({ detail: "終了しました" });
    });
    expect(badge()).toBeUndefined();
    wear("4");
    drawn.unmount();
    expect(marks.has("the-place")).toBe(false);
    watching.unmount();
  });

  it("drawn in a second place under an id of its own (a status item's card), is a page of its own: closing it leaves the pane's open", () => {
    const pane = draw(
      <ExtensionPageFrame
        repository={anExtension("me/two")}
        title="Two"
        visible={false}
      />,
    );
    const card = render(
      <InArea>
        <ExtensionPageFrame
          repository={anExtension("me/two")}
          id="status:me/two"
          title="Two"
          visible
        />
      </InArea>,
    );
    const pages = pageHostSurface(AREA).pages;
    expect(pages.get("status:me/two")?.repository).toBe("me/two");
    expect(pages.get("status:me/two")?.shown).toBe(true);
    card.unmount();
    expect(pages.has("status:me/two")).toBe(false);
    expect(pages.has("me/two")).toBe(true);
    pane.unmount();
  });

  it("whose UI host is down says why instead of waiting, and 再試行 asks for the host and waits again", () => {
    draw(
      <ExtensionPageFrame
        repository={anExtension("me/down")}
        title="Down"
        visible
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Down を起動中…");
    react(() => {
      hostState({ roles: ["ui"], state: "down", message: "終了しました" });
    });
    expect(screen.getByText("終了しました")).toBeInTheDocument();
    const before = started;
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(started).toBe(before + 1);
    expect(screen.getByRole("status")).toHaveTextContent("Down を起動中…");
    expect(document.querySelector(".page-host-page")).toHaveFocus();
  });

  it("on screen: drawn, shown, and its keys the page's", () => {
    draw(
      <ExtensionPageFrame
        repository={anExtension("me/pager")}
        title="Pager"
        visible
      />,
    );
    const page = pageHostSurface(AREA).pages.get("me/pager")!;
    expect(page.shown).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent("Pager を起動中…");
    react(() => {
      page.rendered([
        {
          type: "list",
          id: "files",
          rows: [
            { id: "a", label: "a.ts" },
            { id: "b", label: "b.ts" },
          ],
        },
      ]);
    });
    const host = document.querySelector(".page-host-page") as HTMLElement;
    expect(host).toHaveFocus();
    fireEvent.keyDown(host, { key: "j", code: "KeyJ" });
    expect(screen.getByRole("treeitem", { name: /b\.ts/u })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    cleanup();
    expect(page.shown).toBe(false);
  });

  it("marks what its keys act on only while it has them, and a press of its button brings them", () => {
    const other = document.createElement("textarea");
    document.body.append(other);
    draw(
      <ExtensionPageFrame
        repository={anExtension("me/bar")}
        title="Bar"
        visible
      />,
    );
    react(() => {
      pageHostSurface(AREA)
        .pages.get("me/bar")!
        .rendered([
          {
            type: "toolbar",
            items: [{ kind: "button", action: "go", label: "Go" }],
          },
        ]);
    });
    const button = screen.getByRole("button", { name: "Go" });
    expect(button).toHaveAttribute("data-focused");
    react(() => {
      other.focus();
    });
    expect(button).not.toHaveAttribute("data-focused");
    fireEvent.pointerDown(button);
    expect(document.querySelector(".page-host-page")).toHaveFocus();
    expect(button).toHaveAttribute("data-focused");
    other.remove();
  });

  it("coming to the front in a pane the keyboard is not in, takes nothing, and has the keys once they come", () => {
    const field = document.createElement("textarea");
    field.dataset["focusHome"] = "";
    const other = document.createElement("div");
    other.append(field);
    document.body.append(other);
    const pane = (name: string): ChildIdentity => ({
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      paneId: aPaneId(`pane-${name}`),
      page: {
        id: aPageId(name),
        content: { kind: "extension", extension: anExtension(`me/${name}`) },
      },
    });
    const drawn = draw(
      <ExtensionPageFrame
        repository={anExtension("me/pager")}
        title="Pager"
        visible={false}
      />,
    );
    registerRegion(pane("other"), other);
    registerRegion(pane("pager"), drawn.container);
    place({ identity: pane("other"), sequence: 1 });
    drawn.rerender(
      <ExtensionPageFrame
        repository={anExtension("me/pager")}
        title="Pager"
        visible
      />,
    );
    expect(field).toHaveFocus();
    place({ identity: pane("pager"), sequence: 2 });
    expect(document.querySelector(".page-host-page")).toHaveFocus();
    resetKeyboardForTests();
    other.remove();
  });

  it("takes the keys back from its own web frame, whichever page was drawn last", () => {
    draw(
      <>
        <div id="one">
          <ExtensionPageFrame
            repository={anExtension("me/one")}
            title="One"
            visible
          />
        </div>
        <div id="two">
          <ExtensionPageFrame
            repository={anExtension("me/two")}
            title="Two"
            visible
          />
        </div>
      </>,
    );
    const pages = pageHostSurface(AREA).pages;
    react(() => {
      pages.get("me/one")!.leaveFrame("r");
    });
    expect(document.querySelector("#one .page-host-page")).toHaveFocus();
    react(() => {
      pages.get("me/two")!.leaveFrame("r");
    });
    expect(document.querySelector("#two .page-host-page")).toHaveFocus();
  });

  it("draws sections, a toolbar and a row's menu in the quick pick", async () => {
    const asked: QuickPickRequestWire[] = [];
    pageHostSurface(AREA).ask = (request: QuickPickRequestWire) => {
      asked.push(request);
      return Promise.resolve(CANCELLED);
    };
    draw(
      <ExtensionPageFrame
        repository={anExtension("me/pager")}
        title="Pager"
        visible
      />,
    );
    const page = pageHostSurface(AREA).pages.get("me/pager")!;
    react(() => {
      page.rendered([
        {
          type: "toolbar",
          items: [
            { kind: "button", action: "refresh", label: "Refresh", key: "R" },
          ],
        },
        {
          type: "list",
          id: "files",
          sections: [
            {
              id: "s",
              title: "Staged",
              rows: [
                {
                  id: "a",
                  label: "a.ts",
                  menu: [{ action: "drop", label: "Drop" }],
                },
              ],
            },
          ],
        },
      ]);
    });
    expect(screen.getByRole("button", { name: /Refresh/u })).toHaveTextContent(
      "R",
    );
    expect(screen.getByRole("treeitem", { name: /Staged/u })).toHaveAttribute(
      "data-heading",
    );
    const host = document.querySelector(".page-host-page") as HTMLElement;
    // The list has the keys after the toolbar's <Tab>; `m` on the heading beeps.
    fireEvent.keyDown(host, { key: "Tab", code: "Tab" });
    fireEvent.keyDown(host, { key: "j", code: "KeyJ" });
    fireEvent.keyDown(host, { key: "m", code: "KeyM" });
    await react(() => Promise.resolve());
    expect(asked).toMatchObject([
      {
        title: "me/pager",
        question: "a.ts",
        rows: [{ label: "Drop" }],
      },
    ]);
    expect(page.asking).toBe(false);
  });

  it("draws a form, a table, markdown and a progress bar; a field takes its own keys", () => {
    const events: unknown[] = [];
    const surface = pageHostSurface(AREA);
    surface.event = (_page, event) => events.push(event);
    // There is no UI host here: the part at the other end hears all the same.
    surface.hears = () => true;
    draw(
      <ExtensionPageFrame
        repository={anExtension("me/pager")}
        title="Pager"
        visible
      />,
    );
    const page = pageHostSurface(AREA).pages.get("me/pager")!;
    react(() => {
      page.rendered([
        {
          type: "form",
          id: "opts",
          change: "set",
          fields: [{ kind: "text", id: "name", label: "Name", value: "x" }],
        },
        {
          type: "table",
          id: "runs",
          columns: [{ id: "seed", label: "Seed", sortable: true }],
          rows: [
            { id: "r1", cells: { seed: 10 } },
            { id: "r2", cells: { seed: 2 } },
          ],
        },
        { type: "markdown", text: "# Title\n\n**bold** [link](https://x.y)" },
        { type: "progress", value: 0.25, label: "Running" },
        { type: "kbd", keys: "<C-d>" },
      ]);
    });
    expect(screen.getByRole("heading", { name: "Title" })).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "Running" }),
    ).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByText("Ctrl+D")).toBeInTheDocument();
    const host = document.querySelector(".page-host-page") as HTMLElement;
    fireEvent.keyDown(host, { key: "i", code: "KeyI" });
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input).toHaveFocus();
    // The field's keys are its own: the page's `j` is not taken.
    fireEvent.change(input, { target: { value: "xj" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(events).toEqual([
      { event: "show" },
      {
        event: "action",
        name: "set",
        item: { node: "opts", field: { id: "name", value: "xj" } },
      },
    ]);
    // A table heading sorts.
    fireEvent.click(screen.getByRole("columnheader", { name: /Seed/u }));
    expect(screen.getAllByRole("row").map((row) => row.textContent)).toEqual([
      "Seed",
      "2",
      "10",
    ]);
  });
});
