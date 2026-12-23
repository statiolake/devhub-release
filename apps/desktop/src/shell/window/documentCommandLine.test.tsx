// @vitest-environment jsdom

/**
 * The document's own command line (`DocumentCommandLine.tsx`): who runs a
 * line is judged by the commands main named, however soon it was typed.
 * The line's editor is a stand-in that keeps what it was given.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CommandLineNowWire } from "../../ipc/commandLine";
import type { ShellBridge } from "../../ipc/contract";
import type { LineEditorOptions } from "../../editor/page/lineEditor";
import { fakeOf } from "../../model/fake.testKit";
import { installResizeObserver } from "../conversation/surface.testKit";

const { lines } = vi.hoisted(() => ({ lines: [] as LineEditorOptions[] }));

vi.mock("../../editor/page/lineEditor", () => ({
  LINE_EDITOR: "devhub-line-editor",
  prepareLine: () => undefined,
  LineEditor: class {
    text = "";
    constructor(options: LineEditorOptions) {
      lines.push(options);
    }
    focus() {}
    dispose() {}
  },
}));

const { followCommandHistory } = await import(
  "../../editor/page/commandHistory"
);
const { DocumentCommandLine } = await import("./DocumentCommandLine");
const { openCommandLine } = await import("../../editor/page/lineLayer");

const NOW: CommandLineNowWire = {
  entries: [
    { name: "new_workspace", category: "", keys: [], needs: "nothing" },
  ],
  extensionEditorCommands: [
    { repository: "o/r", name: "Review", ex: "review" },
  ],
};

/** The line opened, before main has said what the commands are. */
function opened() {
  const asked: ((now: CommandLineNowWire) => void)[] = [];
  const run = vi.fn(async () => null);
  const failed = vi.fn();
  window.devhub = fakeOf<ShellBridge>("ShellBridge", {
    commandLineNow: () =>
      new Promise<CommandLineNowWire>((resolve) => {
        asked.push(resolve);
      }),
    runCommandLine: run,
    raiseFailure: failed,
    readClipboard: async () => "",
    onEditorSettings: () => () => undefined,
  });
  render(<DocumentCommandLine />);
  act(() => {
    openCommandLine(null);
  });
  const submit = async (text: string) => {
    await act(async () => {
      lines.at(-1)!.submit(text);
    });
  };
  const come = () =>
    act(async () => {
      asked[0](NOW);
    });
  return { run, failed, submit, come };
}

beforeAll(() => {
  installResizeObserver();
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  lines.length = 0;
  delete window.devhub;
});

describe("a line run before the commands have come", () => {
  it("is run once they have, and not refused as unknown", async () => {
    const { run, submit, come } = opened();
    await submit("new_workspace");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(run).not.toHaveBeenCalled();
    await come();
    expect(run).toHaveBeenCalledWith("new_workspace", true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(lines).toHaveLength(1);
  });

  it("opens again with why when it names nothing, and is closed by its cancel", async () => {
    const { run, submit, come } = opened();
    await submit("nosuch");
    expect(lines).toHaveLength(1);
    await come();
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("nosuch");
    expect(lines.at(-1)!.start).toBe("nosuch");
    act(() => {
      lines.at(-1)!.cancel();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".devhub-editor-cmdline")).toBeNull();
  });

  it("leaves the line opened meanwhile, and says the refusal as a failure", async () => {
    const { failed, submit, come } = opened();
    await submit("nosuch");
    act(() => {
      openCommandLine(null);
    });
    expect(lines).toHaveLength(2);
    await come();
    expect(lines).toHaveLength(2);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("says that an extension's Editor command needs an Editor, though its name came as late", async () => {
    const { submit, come } = opened();
    await submit("review");
    await come();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "review はエディタのコマンドです",
    );
  });

  it("offers the lines typed before that run there, and `<Up>` brings back any, to be mended", async () => {
    const stop = followCommandHistory({
      onCommandLineHistory: (listener) => {
        listener(["wirte", "new_workspace", "w", "only"]);
        return () => undefined;
      },
      commandLineTyped: () => undefined,
    });
    try {
      const { come } = opened();
      await come();
      expect(
        screen.getAllByRole("option").map((row) => row.textContent),
      ).toEqual(["new_workspace"]);
      const list = lines.at(-1)!.list!;
      expect(list.move(-1)).toBe("only");
      act(() => {
        expect(list.move(1)).toBeUndefined();
      });
      expect(list.selected()).toBe("new_workspace");
      act(() => {
        list.move(-1);
      });
      expect(list.selected()).toBeUndefined();
      // Down from the last row is the first.
      act(() => {
        list.move(1);
      });
      act(() => {
        list.move(1);
      });
      expect(list.selected()).toBe("new_workspace");
    } finally {
      stop();
    }
  });

  it("chooses and runs only the rows that run there: a disabled one is passed over, and a press on it does nothing", async () => {
    const { run, come } = opened();
    await come();
    act(() => {
      lines.at(-1)!.edited!("w");
    });
    const rows = screen.getAllByRole("option");
    const wall = rows.find((row) => row.textContent.startsWith("wall"))!;
    expect(wall).toHaveAttribute("aria-disabled", "true");
    const list = lines.at(-1)!.list!;
    const chosen = new Set<string | undefined>();
    for (let step = 0; step <= rows.length; step += 1) {
      act(() => {
        list.move(1);
      });
      chosen.add(list.selected());
    }
    expect(chosen).toContain("new_workspace");
    expect(chosen).not.toContain("wall");
    fireEvent.click(wall);
    await act(async () => undefined);
    expect(run).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    // Opened again, DevHub's commands are there before main names them anew.
    act(() => {
      lines.at(-1)!.cancel();
      openCommandLine(null);
    });
    act(() => {
      lines.at(-1)!.edited!("new_work");
    });
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("new_workspace");
  });
});
