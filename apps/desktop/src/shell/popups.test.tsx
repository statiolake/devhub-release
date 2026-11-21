// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  PopupOpen,
  popupOpen,
  popupOpenAttribute,
  popupOpened,
  reportPopups,
  watchPopups,
} from "./popups";

afterEach(cleanup);

function Toggle({ label }: { readonly label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open ? (
        <div role="dialog" aria-label={label}>
          <PopupOpen />
        </div>
      ) : null}
    </>
  );
}

describe("popups on a page", () => {
  it("says open when the first opens and closed when the last closes, once each", () => {
    const told: boolean[] = [];
    const stop = watchPopups((open) => told.push(open));
    const first = popupOpened();
    const second = popupOpened();
    expect(told).toEqual([true]);
    first();
    // Closing twice is closing once: the second is still open.
    first();
    expect(popupOpen()).toBe(true);
    expect(told).toEqual([true]);
    second();
    expect(told).toEqual([true, false]);
    expect(popupOpen()).toBe(false);
    stop();
  });

  it("tells a watcher that starts while one is open at once", () => {
    const close = popupOpened();
    const told: boolean[] = [];
    const stop = watchPopups((open) => told.push(open));
    expect(told).toEqual([true]);
    close();
    stop();
  });

  it("counts a popup open for as long as it is drawn", () => {
    const told: boolean[] = [];
    const stop = watchPopups((open) => told.push(open));
    render(
      <>
        <Toggle label="menu" />
        <Toggle label="card" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    fireEvent.click(screen.getByRole("button", { name: "card" }));
    expect(told).toEqual([true]);
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    expect(told).toEqual([true]);
    fireEvent.click(screen.getByRole("button", { name: "card" }));
    expect(told).toEqual([true, false]);
    stop();
  });

  it("tells main and marks the page's root while one is open", () => {
    const said: boolean[] = [];
    const root = document.createElement("div");
    const stop = reportPopups(
      {
        popupOpen: (open) => {
          said.push(open);
          return Promise.resolve();
        },
      },
      root,
    );
    const close = popupOpened();
    expect(said).toEqual([true]);
    expect(root).toHaveAttribute(popupOpenAttribute);
    close();
    expect(said).toEqual([true, false]);
    expect(root).not.toHaveAttribute(popupOpenAttribute);
    stop();
  });

  it("does not catch main failing to hear it: the failure is left to the page's root", () => {
    // A promise that records whoever handles it. Main not hearing is a popup
    // under another view, which nothing on this page can put right, so
    // nothing here may handle it: the page's root failure handler does.
    const handled: string[] = [];
    const answer = {
      then: () => {
        handled.push("then");
        return answer;
      },
      catch: () => {
        handled.push("catch");
        return answer;
      },
      finally: () => {
        handled.push("finally");
        return answer;
      },
    } as unknown as Promise<void>;
    const stop = reportPopups(
      { popupOpen: () => answer },
      document.createElement("div"),
    );
    const close = popupOpened();
    close();
    stop();
    expect(handled).toEqual([]);
  });
});

describe("where another view is laid over the Agents page", () => {
  const css = readFileSync("src/shell/agents/agentsPage.css", "utf8");

  it("draws nothing there while a popup is open, so the lifted view does not hide it", () => {
    expect(css).toMatch(
      /:root\[data-popup-open\] \[data-laid-over\] \{\s*visibility: hidden;/,
    );
    expect(popupOpenAttribute).toBe("data-popup-open");
  });

  it("paints the pane's ground on the pane, not under the board", () => {
    const page = /\.agents-page \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(page).not.toMatch(/background/);
    const main = /\.agents-main \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(main).toMatch(/background: var\(--surface\)/);
  });
});
