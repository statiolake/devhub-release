// @vitest-environment jsdom

/**
 * What stays for its leaving (`motion.tsx`): drawn, marked, for the exit's
 * time after it is no longer given, and then gone for good.
 */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLingering } from "./motion";

function List({ items }: { readonly items: readonly string[] }) {
  const drawn = useLingering(items, (one) => one);
  return (
    <ul>
      {drawn.map(({ item, leaving }) => (
        <li key={item} data-leaving={leaving ? "" : undefined}>
          {item}
        </li>
      ))}
    </ul>
  );
}

const shown = (root: HTMLElement) =>
  [...root.querySelectorAll("li")].map(
    (one) => `${one.textContent}${one.hasAttribute("data-leaving") ? "-" : ""}`,
  );

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.style.setProperty("--motion-exit", "140ms");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.style.removeProperty("--motion-exit");
});

describe("a list whose items stay for their leaving", () => {
  it("keeps one that went where it was, marked, for the exit's time, and then drops it for good", () => {
    const drawn = render(<List items={["a", "b", "c"]} />);
    drawn.rerender(<List items={["a", "c"]} />);
    expect(shown(drawn.container)).toEqual(["a", "b-", "c"]);
    act(() => {
      vi.advanceTimersByTime(140);
    });
    expect(shown(drawn.container)).toEqual(["a", "c"]);
    // Seen in the app as a dialog that never left the window: a later
    // render must not find it gone a second time.
    drawn.rerender(<List items={["a", "c"]} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(shown(drawn.container)).toEqual(["a", "c"]);
  });

  it("is itself again when it comes back while leaving", () => {
    const drawn = render(<List items={["a", "b"]} />);
    drawn.rerender(<List items={["a"]} />);
    drawn.rerender(<List items={["a", "b"]} />);
    expect(shown(drawn.container)).toEqual(["a", "b"]);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(shown(drawn.container)).toEqual(["a", "b"]);
  });

  it("drops one at once where nothing can move", () => {
    document.documentElement.style.setProperty("--motion-exit", "0ms");
    const drawn = render(<List items={["a", "b"]} />);
    drawn.rerender(<List items={["a"]} />);
    expect(shown(drawn.container)).toEqual(["a"]);
  });
});
