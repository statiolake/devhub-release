// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLongPress, LONG_PRESS_MS } from "./longPress";
import { READ_MS } from "../model/hand";
import { PhoneUiLayer, PhoneUiStore } from "./phoneUi";
import { installRoleKeys } from "../shell/accessibility/roleKeys";

// As the page's document has them.
installRoleKeys(document);

/** A pointer event as a finger (or a mouse) raises it. */
function pointer(
  target: Element,
  type: string,
  init: {
    readonly pointerType?: string;
    readonly x?: number;
    readonly y?: number;
  } = {},
): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.x ?? 10,
    clientY: init.y ?? 20,
  });
  Object.defineProperties(event, {
    pointerType: { value: init.pointerType ?? "touch" },
    pointerId: { value: 1 },
    isPrimary: { value: true },
  });
  target.dispatchEvent(event);
}

let stop: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  stop = installLongPress(document);
});

afterEach(() => {
  stop();
  cleanup();
  vi.useRealTimers();
});

function Row({ onMenu }: { readonly onMenu: (x: number, y: number) => void }) {
  return (
    <button
      type="button"
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
    >
      Agent row
    </button>
  );
}

describe("a long press on the phone", () => {
  it("is the row's right click, where the finger is, and its tap is no tap", () => {
    const menu = vi.fn();
    const click = vi.fn();
    render(
      <div onClick={click}>
        <Row onMenu={menu} />
      </div>,
    );
    const row = screen.getByRole("button", { name: "Agent row" });
    pointer(row, "pointerdown", { x: 30, y: 40 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 1));
    expect(menu).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(menu).toHaveBeenCalledWith(30, 40);
    pointer(row, "pointerup", { x: 30, y: 40 });
    fireEvent.click(row);
    expect(click).not.toHaveBeenCalled();
    // The next tap is a tap.
    pointer(row, "pointerdown");
    pointer(row, "pointerup");
    fireEvent.click(row);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("is nothing when the finger moves, lifts early, or is a mouse", () => {
    const menu = vi.fn();
    render(<Row onMenu={menu} />);
    const row = screen.getByRole("button", { name: "Agent row" });
    pointer(row, "pointerdown", { x: 0, y: 0 });
    pointer(row, "pointermove", { x: 0, y: 30 });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    pointer(row, "pointerdown");
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS / 2));
    pointer(row, "pointerup");
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    pointer(row, "pointerdown", { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(menu).not.toHaveBeenCalled();
  });

  it("keeps the tap of a press nothing answered: words stay selectable", () => {
    const click = vi.fn();
    render(
      <p onClick={click}>
        <span>Some words</span>
      </p>,
    );
    const words = screen.getByText("Some words");
    pointer(words, "pointerdown");
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    pointer(words, "pointerup");
    fireEvent.click(words);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("opens the row's menu on the page, and answers the item chosen", async () => {
    const store = new PhoneUiStore();
    let chosen: Promise<string | undefined> | undefined;
    render(
      <>
        <button
          type="button"
          onContextMenu={(event) => {
            event.preventDefault();
            chosen = store.menu({
              items: [
                { id: "rename", label: "Rename…" },
                { id: "gone", label: "Not now", enabled: false },
                {
                  id: "more",
                  label: "More",
                  submenu: [{ id: "copy", label: "Copy Link" }],
                },
                { id: "stop", label: "Stop", separatorBefore: true },
              ],
              at: { x: event.clientX, y: event.clientY },
            });
          }}
        >
          Agent row
        </button>
        <PhoneUiLayer store={store} />
      </>,
    );
    pointer(screen.getByRole("button", { name: "Agent row" }), "pointerdown");
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    const items = screen.getAllByRole("menuitem");
    expect(items.map((each) => each.textContent)).toEqual([
      "Rename…",
      "Not now",
      "Copy Link",
      "Stop",
      "キャンセル",
    ]);
    expect((items[1] as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.click(items[2]!);
    await expect(chosen).resolves.toBe("copy");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("puts a menu away with Escape, choosing nothing", async () => {
    const store = new PhoneUiStore();
    render(<PhoneUiLayer store={store} />);
    let chosen: Promise<string | undefined> | undefined;
    act(() => {
      chosen = store.menu({
        items: [{ id: "a", label: "A" }],
        at: { x: 0, y: 0 },
      });
    });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await expect(chosen).resolves.toBeUndefined();
  });
});

describe("a file a link opens, from the phone", () => {
  it("is shown, and opened on the desktop only when the person says so", async () => {
    const store = new PhoneUiStore();
    render(<PhoneUiLayer store={store} />);
    let answer: Promise<boolean> | undefined;
    act(() => {
      answer = store.confirmOnDesktop({
        title: "デスクトップのエディタで開く",
        detail: "/w/a.ts:3-9",
      });
    });
    expect(screen.getByRole("dialog").textContent).toContain("/w/a.ts:3-9");
    fireEvent.click(screen.getByRole("button", { name: "デスクトップで開く" }));
    await expect(answer).resolves.toBe(true);
    act(() => store.say("/w/a.ts:3-9 is open in the Editor on the desktop."));
    expect(screen.getByRole("status").textContent).toContain(
      "is open in the Editor on the desktop",
    );
  });

  it("says a word about the desktop for a while, and one about a question until it is answered", async () => {
    vi.useFakeTimers();
    try {
      const store = new PhoneUiStore();
      render(<PhoneUiLayer store={store} />);
      const said = () =>
        screen
          .queryAllByRole("status")
          .map((each) => each.querySelector("span")?.textContent);
      let answer: () => void = () => undefined;
      act(() => {
        store.say("opened there");
        store.say(
          "asked there",
          new Promise<void>((resolve) => (answer = resolve)),
        );
      });
      expect(said()).toEqual(["opened there", "asked there"]);
      await act(() => vi.advanceTimersByTimeAsync(READ_MS));
      expect(said()).toEqual(["asked there"]);
      await act(async () => {
        answer();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(said()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
