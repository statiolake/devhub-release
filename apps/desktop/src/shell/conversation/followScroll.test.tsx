// @vitest-environment jsdom

/**
 * Following the end of the transcript (`followScroll.ts`): it follows new
 * output while it is at the end, through anything that moves the content
 * without the person scrolling, until the person scrolls away; and a send
 * brings it back.
 *
 * jsdom lays nothing out: the scroller's geometry is set by hand, and the
 * ResizeObserver is a fake whose callbacks the test runs.
 */

import { COMMAND_HELD } from "../../model/keyPress.testKit";
import { fakeResizeObserver } from "../resizing.testKit";
import { drawnAt } from "../cssZoom.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markScrollIntent, useFollowScroll } from "./followScroll";
import { keepView, takeView } from "../window/keptViews";
import { draw } from "./surface.testKit";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
  user,
} from "./transcripts.fixture";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */

let observers: ReturnType<typeof fakeResizeObserver>;
beforeEach(() => {
  observers = fakeResizeObserver();
  // The person's wheel, keys and presses count for a moment after: the clock
  // is the test's, so that moment passes only when a test says so.
  vi.useFakeTimers({ toFake: ["performance"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  observers.restore();
});

/** The browser laid out what was drawn: the transcript's box has grown. */
function laidOut() {
  observers.resized(transcriptBox());
}

/** Long enough for the person's last input to be over. */
function later() {
  vi.advanceTimersByTime(1_000);
}

function scroller(): HTMLElement {
  return document.querySelector<HTMLElement>(".conversation-scroll")!;
}

function transcriptBox(): HTMLElement {
  return document.querySelector<HTMLElement>(".conversation-transcript")!;
}

/**
 * The scroller's geometry, as a browser keeps it: the position is clamped to
 * what the content allows. It starts at the end, and the surface is told so.
 */
function geometry(element: HTMLElement) {
  let height = 1_000;
  let view = 200;
  let top = height - view;
  const clamp = () => {
    top = Math.max(0, Math.min(top, height - view));
  };
  Object.defineProperty(element, "clientHeight", { get: () => view });
  Object.defineProperty(element, "scrollHeight", { get: () => height });
  Object.defineProperty(element, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
      clamp();
    },
  });
  fireEvent.scroll(element);
  return {
    /** Content grows, and nothing has followed it yet. */
    grow(by: number) {
      height += by;
    },
    /** Content shrinks: the position is clamped, and a scroll is due. */
    shrink(by: number) {
      height -= by;
      clamp();
    },
    /** The view gets taller (the composer emptied by a send). */
    widenView(by: number) {
      view += by;
      clamp();
    },
    /** A scroll nobody made (anchoring, a clamp), read now. */
    moved(value = top) {
      top = value;
      clamp();
      fireEvent.scroll(element);
    },
    /** The person turning the wheel to `value`. */
    wheelTo(value: number) {
      fireEvent.wheel(element, { deltaY: value < top ? -100 : 100 });
      top = value;
      clamp();
      fireEvent.scroll(element);
    },
    get top() {
      return top;
    },
    bottom: () => height - view,
  };
}

const first = [
  entryEvent(user("u1", "one")),
  entryEvent(assistant("a1", "reply")),
];
const second = [...first, entryEvent(user("u2", "two"))];
const third = [...second, entryEvent(assistant("a2", "reply again"))];

/** The way back down, whichever label it has; null when it is not offered. */
function wayDown(): HTMLElement | null {
  return screen.queryByRole("button", { name: /^(新しい出力|最新)$/ });
}

let undo: (() => void) | undefined;
afterEach(() => {
  undo?.();
  undo = undefined;
});

describe("following the end", () => {
  it("follows new output while at the bottom, offering no way down", () => {
    const { redraw } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    expect(wayDown()).toBeNull();
    expect(scroller()).toHaveAttribute("data-following");
    box.grow(300);
    redraw(foldedTranscript(second));
    laidOut();
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
  });

  it("stays at the end when a shrink's scroll is read after something else grew", () => {
    // The send: the composer empties and the "sending" bubble gives way to
    // its echo — the position is clamped up — and before that scroll is read
    // a diagram has grown under the last line. Read as a
    // direction, that was the person scrolling up.
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    box.widenView(40);
    box.shrink(30);
    box.grow(80);
    box.moved();
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
  });

  it("stays at the end through growth read late and scroll anchoring, in either direction", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    // A cut message draws its Show all before the scroll event is read.
    box.grow(28);
    box.moved();
    expect(box.top).toBe(box.bottom());
    // Anchoring moving the lines down as something above them is laid out.
    box.grow(300);
    box.moved(box.top + 300);
    expect(box.top).toBe(box.bottom());
    // And up, as something above them shrinks.
    box.moved(box.top - 120);
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
  });

  it("follows the transcript growing without a new entry, padding included", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    expect(observers.watches(transcriptBox(), "border-box")).toBe(true);
    // A diagram drawn, a picture loaded, a cut message's Show all.
    box.grow(250);
    laidOut();
    expect(box.top).toBe(box.bottom());
    // The view resized (the composer grew).
    box.widenView(-60);
    observers.resized(scroller());
    expect(box.top).toBe(box.bottom());
  });

  it("leaves the end when the person turns the wheel up, and holds where they put it", () => {
    const { redraw } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    box.wheelTo(box.top - 40);
    expect(wayDown()).toHaveAccessibleName("最新");
    expect(scroller()).not.toHaveAttribute("data-following");
    later();
    // Away from the end, nothing moves it: not output, not a shrink.
    box.grow(300);
    redraw(foldedTranscript(second));
    laidOut();
    expect(box.top).toBe(box.bottom() - 340);
    expect(wayDown()).toHaveAccessibleName("新しい出力");
    // A scroll down that is theirs is held where they put it.
    box.wheelTo(box.top + 10);
    expect(box.top).toBe(box.bottom() - 330);
  });

  it("does not leave the end for a wheel turned down at it", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    fireEvent.wheel(scroller(), { deltaY: 100 });
    box.grow(50);
    box.moved();
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
  });

  it("leaves the end for a key that scrolls, but not for one typed in a field", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    const field = screen.getByRole("textbox", {
      name: "エージェントへのメッセージ",
    });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    box.moved(box.top - 100);
    expect(wayDown()).toBeNull();
    later();
    fireEvent.keyDown(document.body, { key: "PageUp" });
    box.moved(box.top - 100);
    expect(wayDown()).toHaveAccessibleName("最新");
  });

  it("leaves the end for a drag of the scrollbar, not for a press on the words", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    // A press on the words, and content clamps the view meanwhile.
    fireEvent.pointerDown(transcriptBox());
    box.shrink(20);
    box.grow(60);
    box.moved();
    expect(wayDown()).toBeNull();
    fireEvent.pointerUp(window);
    later();
    // The scrollbar is the scroller's own box.
    fireEvent.pointerDown(scroller());
    box.moved(box.top - 200);
    expect(wayDown()).toHaveAccessibleName("最新");
    fireEvent.pointerUp(window);
  });

  it("leaves the end when code moves the view for the person (find, a reveal)", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    markScrollIntent(scroller());
    box.moved(300);
    expect(wayDown()).toHaveAccessibleName("最新");
  });

  describe("what the person opens and closes", () => {
    /** A tool call at the end; where its summary is on screen is the test's. */
    const withCall = (...after: Parameters<typeof foldedTranscript>[0]) =>
      foldedTranscript([
        ...first,
        entryEvent(tool("t1", "Bash: ls")),
        ...after,
      ]);
    function drawn() {
      const { redraw } = draw(withCall());
      const box = geometry(scroller());
      const summary = document.querySelector<HTMLElement>(
        ".conversation-tool-summary",
      )!;
      return { redraw, box, summary };
    }

    const next = () => withCall(entryEvent(assistant("a2", "next")));
    /** The call opened at the end, and an entry arriving under it. */
    function openedThenNext() {
      const made = drawn();
      const { redraw, box, summary } = made;
      fireEvent.click(summary);
      (summary.parentElement as HTMLDetailsElement).open = true;
      box.grow(160);
      laidOut();
      box.grow(20);
      redraw(next());
      laidOut();
      return made;
    }

    it("opens under the pointer, and is not carried away by what arrives", () => {
      const { box } = openedThenNext();
      expect(box.top).toBe(800);
      expect(scroller()).not.toHaveAttribute("data-following");
      expect(wayDown()).toHaveTextContent("新しい出力");
    });

    it("follows again once the person goes to the end", () => {
      const { box, redraw } = openedThenNext();
      box.wheelTo(box.bottom());
      expect(wayDown()).toBeNull();
      later();
      box.grow(50);
      redraw(withCall(entryEvent(assistant("a2", "next, longer"))));
      laidOut();
      expect(box.top).toBe(box.bottom());
    });

    it("follows again once what was opened is closed with the end in view", () => {
      const { box, summary, redraw } = openedThenNext();
      fireEvent.click(summary);
      Object.defineProperty(transcriptBox(), "offsetHeight", { value: 1_000 });
      box.shrink(180);
      act(laidOut);
      expect(box.top).toBe(800);
      expect(scroller()).toHaveAttribute("data-following");
      expect(wayDown()).toBeNull();
      box.grow(100);
      redraw(
        withCall(
          entryEvent(assistant("a2", "next")),
          entryEvent(assistant("a3", "more")),
        ),
      );
      laidOut();
      expect(box.top).toBe(box.bottom());
    });

    it("offers no way down while the end is in view", () => {
      const { redraw, summary } = drawn();
      fireEvent.click(summary);
      redraw(next());
      laidOut();
      expect(wayDown()).toBeNull();
      expect(scroller()).not.toHaveAttribute("data-following");
    });

    it("keeps the room a close at the end takes, until the person scrolls up from it", () => {
      const { box, summary } = drawn();
      (summary.parentElement as HTMLDetailsElement).open = true;
      const follow = document.querySelector<HTMLElement>(
        ".conversation-follow",
      )!;
      Object.defineProperty(transcriptBox(), "offsetHeight", {
        value: 900,
        configurable: true,
      });
      fireEvent.click(summary);
      expect(follow.style.minHeight).toBe("1000px");
      laidOut();
      expect(follow.style.minHeight).toBe("1000px");
      expect(scroller()).toHaveAttribute("data-following");
      box.wheelTo(750);
      expect(follow.style.minHeight).toBe("950px");
    });

    it("keeps no room when entries went away", () => {
      const { summary } = drawn();
      (summary.parentElement as HTMLDetailsElement).open = true;
      Object.defineProperty(transcriptBox(), "offsetHeight", {
        value: 300,
        configurable: true,
      });
      fireEvent.click(summary);
      laidOut();
      expect(
        document.querySelector<HTMLElement>(".conversation-follow")!.style
          .minHeight,
      ).toBe("");
    });

    it.each([1, 2])(
      "keeps a button under what it closes where it was pressed, at zoom %i",
      (zoom) => {
        undo = drawnAt(zoom);
        const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join(
          "\n",
        );
        draw(foldedTranscript([entryEvent(user("u1", long, "other"))]));
        const box = geometry(scroller());
        box.wheelTo(700);
        later();
        fireEvent.click(screen.getByRole("button", { name: "すべて表示" }));
        const button = screen.getByRole("button", { name: "折りたたむ" });
        let top = 100 * zoom;
        button.getBoundingClientRect = () => ({ top }) as DOMRect;
        fireEvent.click(button);
        // What went from above it took the view to the end, which the browser
        // says first.
        box.shrink(300);
        box.moved();
        top = 0;
        laidOut();
        box.moved();
        expect(box.top).toBe(400);
        expect(scroller()).not.toHaveAttribute("data-following");
      },
    );
  });

  it("goes back to the end and follows when the person sends a message", () => {
    const { redraw, actions } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    box.wheelTo(120);
    expect(wayDown()).toHaveAccessibleName("最新");
    later();
    const field = screen.getByRole("textbox", {
      name: "エージェントへのメッセージ",
    });
    fireEvent.change(field, { target: { value: "and now?" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.send).toHaveBeenCalled();
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
    box.grow(300);
    redraw(foldedTranscript(second));
    laidOut();
    expect(box.top).toBe(box.bottom());
  });

  it("turns its pages from the composer: a key the field has no use for is the transcript's", () => {
    const { redraw } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "エージェントへのメッセージ",
    });
    field.focus();
    // `fireEvent` answers whether the key was left to the field.
    const press = (key: string, init = {}) =>
      !fireEvent.keyDown(field, { key, ...init });
    expect(press("PageUp")).toBe(true);
    fireEvent.scroll(scroller());
    expect(box.top).toBe(box.bottom() - 175);
    // The person's scroll: what arrives is not followed.
    later();
    box.grow(300);
    redraw(foldedTranscript(second));
    laidOut();
    expect(wayDown()).toHaveAccessibleName("新しい出力");
    expect(press("Home", { ctrlKey: true })).toBe(true);
    expect(box.top).toBe(0);
    expect(press("PageDown")).toBe(true);
    expect(box.top).toBe(175);
    expect(press("End", { ctrlKey: true })).toBe(true);
    fireEvent.scroll(scroller());
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
    // With Shift it selects, and Home alone is the line's.
    expect(press("PageUp", { shiftKey: true })).toBe(false);
    expect(press("Home")).toBe(false);
  });

  it("leaves a tall draft its page keys until the caret is at that end", () => {
    draw(foldedTranscript(first));
    const box = geometry(scroller());
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "エージェントへのメッセージ",
    });
    fireEvent.change(field, { target: { value: "one\ntwo\nthree" } });
    const press = (key: string, init = {}) =>
      !fireEvent.keyDown(field, { key, ...init });
    field.setSelectionRange(5, 5);
    // Not taller than its field, it has no page to turn, but it has two ends.
    expect(press("Home", { ctrlKey: true })).toBe(false);
    expect(press("PageUp")).toBe(true);
    Object.defineProperty(field, "scrollHeight", { get: () => 900 });
    Object.defineProperty(field, "clientHeight", { get: () => 300 });
    const was = box.top;
    expect(press("PageUp")).toBe(false);
    expect(box.top).toBe(was);
    field.setSelectionRange(0, 0);
    expect(press("PageUp")).toBe(true);
    expect(box.top).toBeLessThan(was);
  });

  it("pins the transcript to the end when the way down is pressed", () => {
    const { redraw } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    box.wheelTo(120);
    later();
    box.grow(300);
    redraw(foldedTranscript(second));
    laidOut();
    expect(wayDown()).toHaveAccessibleName("新しい出力");
    fireEvent.click(wayDown()!);
    expect(box.top).toBe(box.bottom());
    expect(wayDown()).toBeNull();
    box.grow(300);
    redraw(foldedTranscript(third));
    laidOut();
    expect(box.top).toBe(box.bottom());
  });

  it("resumes following when the person scrolls back to the end themselves", () => {
    const { redraw } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    box.wheelTo(0);
    later();
    box.grow(300);
    redraw(foldedTranscript(second));
    laidOut();
    expect(wayDown()).toHaveAccessibleName("新しい出力");
    box.wheelTo(box.bottom());
    expect(wayDown()).toBeNull();
    later();
    box.grow(300);
    redraw(foldedTranscript(third));
    laidOut();
    expect(box.top).toBe(box.bottom());
    // Scrolled away again with nothing new since: the plain label.
    box.wheelTo(0);
    expect(wayDown()).toHaveAccessibleName("最新");
  });

  it("ignores a parked surface's scrolls, and does not follow while parked", () => {
    const { redraw } = draw(foldedTranscript(first));
    const box = geometry(scroller());
    box.wheelTo(120);
    later();
    redraw(foldedTranscript(first), true);
    box.grow(300);
    redraw(foldedTranscript(second), true);
    expect(box.top).toBe(120);
    redraw(foldedTranscript(second), false);
    expect(box.top).toBe(120);
    expect(wayDown()).toHaveAccessibleName("新しい出力");
  });
});

/**
 * A transcript of three entries 300 px tall each, its view kept under
 * `name` while it is not mounted (`keptViews.ts`). `above` is how tall what
 * stands before them is.
 */
function KeptTranscript({
  name,
  above = { px: 0 },
}: {
  readonly name: string;
  readonly above?: { px: number };
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useFollowScroll({
    scroller,
    content,
    hidden: false,
    revision: 0,
    kept: name,
  });
  return (
    <div ref={scroller} className="kept-scroller">
      <div ref={content} className="kept-content">
        {["e1", "e2", "e3"].map((id, index) => (
          <div
            key={id}
            data-entry-id={id}
            ref={(element) => {
              if (element === null) return;
              Object.defineProperty(element, "offsetTop", {
                get: () => above.px + index * 300,
                configurable: true,
              });
              Object.defineProperty(element, "offsetHeight", {
                get: () => 300,
                configurable: true,
              });
            }}
          />
        ))}
      </div>
    </div>
  );
}

describe("a transcript whose region goes and comes back", () => {
  const keptScroller = () =>
    document.querySelector<HTMLElement>(".kept-scroller")!;
  const keptContent = () =>
    document.querySelector<HTMLElement>(".kept-content")!;

  it("comes back on the entry it was read at, not following", () => {
    const first = render(<KeptTranscript name="conversation:a1" />);
    const box = geometry(keptScroller());
    box.wheelTo(350);
    later();
    expect(keptScroller()).not.toHaveAttribute("data-following");
    first.unmount();

    render(<KeptTranscript name="conversation:a1" />);
    // The new scroller starts at the end, and says so before anything is
    // laid out: that is not the person, and the kept place stands.
    const again = geometry(keptScroller());
    observers.resized(keptContent());
    expect(again.top).toBe(350);
    again.moved();
    expect(keptScroller()).not.toHaveAttribute("data-following");
    // Taken once: nothing is left to put back.
    expect(takeView("conversation:a1")).toBeUndefined();
  });

  it("holds the entry being read as what is above it grows, where the browser does not", () => {
    const above = { px: 0 };
    render(<KeptTranscript name="conversation:a4" above={above} />);
    const box = geometry(keptScroller());
    box.wheelTo(350);
    later();
    above.px = 500;
    box.grow(500);
    /** The style properties the browser has. */
    const browserHas = (style: object) =>
      Object.defineProperty(keptScroller(), "style", {
        value: style,
        configurable: true,
      });
    // Scroll anchoring is the browser's: nothing is moved here as well.
    browserHas({ overflowAnchor: "" });
    observers.resized(keptContent());
    expect(box.top).toBe(350);
    // Safari has none.
    browserHas({});
    observers.resized(keptContent());
    expect(box.top).toBe(850);
  });

  it("keeps nothing for a transcript following its end", () => {
    const first = render(<KeptTranscript name="conversation:a2" />);
    geometry(keptScroller());
    first.unmount();
    expect(takeView("conversation:a2")).toBeUndefined();
  });

  it("lets the person's own scroll win over a place not put back yet", () => {
    keepView("conversation:a3", { entry: "e2", offset: 10 });
    render(<KeptTranscript name="conversation:a3" />);
    const box = geometry(keptScroller());
    box.wheelTo(100);
    observers.resized(keptContent());
    expect(box.top).toBe(100);
  });
});
