// @vitest-environment jsdom

/**
 * The Task Manager page: the header, the tree sorted and folded, and each
 * action handed to main — drawn from a snapshot, asked for while visible.
 */

import { aWorkspaceId, anAgentId } from "../model/ids.testKit";
import {
  aTaskRowWire,
  aTaskSnapshotWire,
  aSystemMemoryWire,
} from "../ipc/taskManager.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TaskManagerApi,
  TaskRowWire,
  TaskSnapshotWire,
} from "../ipc/taskManager";
import { REFRESH_MS, TaskManagerApp } from "./TaskManagerApp";
import { reportUnhandled } from "../shell/failure";
import { shownRows } from "../shell/components/TreeTable";
import { isRowOpen, sortTaskRows, type SortKey } from "./rows";
import { Refusal } from "../model/refusal";
import { fakeOf } from "../model/fake.testKit";

const MB = 1024 ** 2;

const visibleRows = (
  rows: readonly TaskRowWire[],
  key: SortKey,
  toggled: ReadonlySet<string>,
) =>
  shownRows(
    rows,
    (level) => sortTaskRows(level, key),
    (one, depth) => isRowOpen(one, depth, toggled),
  );

function row(
  id: string,
  label: string,
  memoryMb: number,
  cpuPercent: number,
  extra: Partial<TaskRowWire> = {},
): TaskRowWire {
  return aTaskRowWire({
    id,
    kind: "process",
    label,
    memoryBytes: memoryMb * MB,
    residentBytes: (memoryMb * MB) / 2,
    cpuPercent,
    processCount: 1,
    ...extra,
  });
}

const ANALYZER_PROCESS = {
  pid: 122,
  started: "Tue Nov  3 09:12:02 2026",
  args: "/x/rust-analyzer --stdio",
};
const ANALYZER = row("pid:122", "rust-analyzer", 1800, 48, {
  detail: "rterm0001",
  process: ANALYZER_PROCESS,
  actions: ["kill"],
});
const SNAPSHOT: TaskSnapshotWire = aTaskSnapshotWire({
  memoryMetric: "footprint",
  system: aSystemMemoryWire({
    totalBytes: 16 * 1024 * MB,
    usedBytes: 14 * 1024 * MB,
    breakdown: {
      appBytes: 9 * 1024 * MB,
      wiredBytes: 3 * 1024 * MB,
      compressedBytes: 2 * 1024 * MB,
      compressorStoredBytes: 6 * 1024 * MB,
      cachedBytes: 1024 * MB,
      freeBytes: 1024 * MB,
    },
    swapUsedBytes: 3 * 1024 * MB,
    swapTotalBytes: 4 * 1024 * MB,
  }),
  total: {
    memoryBytes: 3000 * MB,
    residentBytes: 1200 * MB,
    cpuPercent: 60,
    processCount: 4,
  },
  rows: [
    row("devhub", "DevHub", 800, 5, { kind: "devhub", processCount: 2 }),
    row("workspace:w1", "widget", 2200, 55, {
      kind: "workspace",
      workspaceId: aWorkspaceId("w1"),
      actions: ["reveal"],
      children: [
        row("terminal:w1", "ターミナル", 2000, 50, {
          kind: "group",
          children: [ANALYZER, row("pid:120", "zsh", 200, 2)],
        }),
        row("agent:a1", "Fix the build", 200, 5, {
          kind: "agent",
          agentId: anAgentId("a1"),
          actions: ["stop", "reveal"],
        }),
      ],
    }),
  ],
});

function client(): TaskManagerApi & {
  [K in keyof TaskManagerApi]: ReturnType<typeof vi.fn>;
} {
  return fakeOf("Bridge", {
    snapshot: vi.fn(() => Promise.resolve(SNAPSHOT)),
    stopAgent: vi.fn(() => Promise.resolve()),
    reveal: vi.fn(() => Promise.resolve()),
    kill: vi.fn(() => Promise.resolve()),
    copy: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  });
}

beforeEach(() => {
  // A document with no layout has none.
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function shown(api: TaskManagerApi) {
  render(<TaskManagerApp client={api} />);
  return screen.findByRole("treegrid");
}

describe("the header", () => {
  it("states the machine's memory, its pressure, swap and DevHub's total", async () => {
    await shown(client());
    const header = screen.getByRole("region", { name: "システムメモリ" });
    expect(header).toHaveTextContent("14.0 GB / 16.0 GB 使用");
    expect(header).toHaveTextContent("警告");
    expect(header).toHaveTextContent("スワップ3.00 GB / 4.00 GB");
    expect(header).toHaveTextContent("DevHub2.93 GB· RAM 上 1.17 GB");
    const legend = within(header).getByRole("list", {
      name: "メモリの内訳",
    });
    expect(legend).toHaveTextContent("アプリ9.00 GB");
    expect(legend).toHaveTextContent("固定3.00 GB");
    expect(legend).toHaveTextContent("圧縮2.00 GB（6.00 GB を格納）");
    expect(legend).toHaveTextContent("キャッシュされたファイル1.00 GB");
    expect(legend).toHaveTextContent("空き1.00 GB");
  });
});

describe("the table", () => {
  it("is heaviest first, a Workspace open to its processes, DevHub folded", async () => {
    const grid = await shown(client());
    const names = within(grid)
      .getAllByRole("row")
      .slice(1)
      .map((one) => one.querySelector(".tm-label")?.textContent);
    expect(names).toEqual([
      "widget",
      "ターミナル",
      "rust-analyzer",
      "zsh",
      "Fix the build",
      "DevHub",
    ]);
  });

  it("shows each row's footprint and what of it is in RAM, sortable by either", async () => {
    const grid = await shown(client());
    const analyzer = within(grid)
      .getAllByRole("row")
      .find((one) => one.textContent?.includes("rust-analyzer"))!;
    expect(analyzer).toHaveTextContent("1.76 GB");
    expect(analyzer).toHaveTextContent("900 MB");
    fireEvent.click(within(grid).getByRole("button", { name: "RAM 上" }));
    expect(
      within(grid).getByRole("columnheader", { name: "RAM 上" }),
    ).toHaveAttribute("aria-sort", "descending");
    const toggled = new Set<string>();
    const resident = visibleRows(
      [
        row("a", "swapped out", 1000, 0, { residentBytes: 10 * MB }),
        row("b", "in RAM", 500, 0, { residentBytes: 500 * MB }),
      ],
      "resident",
      toggled,
    );
    expect(resident.map((one) => one.row.label)).toEqual([
      "in RAM",
      "swapped out",
    ]);
  });

  it("folds a row the person closed, and sorts by CPU when asked", () => {
    const toggled = new Set(["terminal:w1"]);
    expect(
      visibleRows(SNAPSHOT.rows, "cpu", toggled).map((one) => one.row.label),
    ).toEqual(["widget", "ターミナル", "Fix the build", "DevHub"]);
  });

  it("is walked and folded from the keyboard, a button in a row pressed by its own keys", async () => {
    const grid = await shown(client());
    const current = () =>
      document
        .getElementById(grid.getAttribute("aria-activedescendant") ?? "")
        ?.querySelector(".tm-label")?.textContent;
    fireEvent.keyDown(grid, { key: "End" });
    expect(current()).toBe("DevHub");
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(current()).toBe("widget");
    const row = within(grid).getByText("widget").closest("[role=row]")!;
    expect(row).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(
      within(grid).getAllByRole("button", { name: "表示" })[0]!,
      {
        key: "Enter",
      },
    );
    expect(row).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(row).toHaveAttribute("aria-expanded", "false");
  });

  it("asks again while visible, one request at a time", async () => {
    const api = client();
    await shown(api);
    expect(api.snapshot).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
    });
    expect(api.snapshot).toHaveBeenCalledTimes(2);
  });

  it("asks nothing while the window is hidden", async () => {
    const api = client();
    await shown(api);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_MS * 3);
    });
    expect(api.snapshot).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
  });
});

describe("what a row does", () => {
  it("hands each action to main", async () => {
    const api = client();
    const grid = await shown(api);
    fireEvent.click(within(grid).getByRole("button", { name: "閉じる" }));
    expect(api.stopAgent).toHaveBeenCalledWith("a1");
    fireEvent.click(within(grid).getAllByRole("button", { name: "表示" })[0]!);
    expect(api.reveal).toHaveBeenCalledWith({
      kind: "workspace",
      workspaceId: "w1",
    });
  });

  it("asks in the window before ending a process, and ends it only on 終了", async () => {
    const api = client();
    const grid = await shown(api);
    fireEvent.click(within(grid).getByRole("button", { name: "終了…" }));
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent("「rust-analyzer」を終了しますか？");
    expect(question).toHaveTextContent("rterm0001 · /x/rust-analyzer --stdio");
    fireEvent.click(
      within(question).getByRole("button", { name: "キャンセル" }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.kill).not.toHaveBeenCalled();
    fireEvent.click(within(grid).getByRole("button", { name: "終了…" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "終了",
      }),
    );
    expect(api.kill).toHaveBeenCalledWith(ANALYZER_PROCESS);
  });

  it("copies the snapshot, and Escape closes the window", async () => {
    const api = client();
    const grid = await shown(api);
    fireEvent.click(
      screen.getByRole("button", { name: "スナップショットをコピー" }),
    );
    expect(api.copy).toHaveBeenCalled();
    fireEvent.keyDown(grid, { key: "Escape" });
    expect(api.close).toHaveBeenCalled();
  });

  /**
   * The window draws a refusal of its own request itself: main sends nothing
   * back, and the shell window's notices may be behind this one.
   */
  it("says why the copy was refused, in this window", async () => {
    const api = client();
    api.copy.mockRejectedValueOnce(new Refusal("the clipboard is locked"));
    await shown(api);
    fireEvent.click(
      screen.getByRole("button", { name: "スナップショットをコピー" }),
    );
    // Named by what was tried, it is a failure.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("コピーできませんでした");
    expect(alert).toHaveTextContent("the clipboard is locked");
  });

  it("says what this page let go of, in this window", async () => {
    await shown(client());
    act(() => {
      reportUnhandled(new Refusal("a listener threw"));
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "a listener threw",
    );
  });

  it("has what the program said behind 「詳細をコピー」, never on screen", async () => {
    await shown(client());
    act(() => {
      reportUnhandled(new TypeError("x is undefined"));
    });
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("x is undefined");
    expect(
      within(alert).getByRole("button", { name: "詳細をコピー" }),
    ).toBeInTheDocument();
  });

  it("says why an action was refused", async () => {
    const api = client();
    api.stopAgent.mockRejectedValueOnce(new Refusal("it is on screen"));
    const grid = await shown(api);
    fireEvent.click(within(grid).getByRole("button", { name: "閉じる" }));
    // A refusal has its own level, here as in the window: the info's.
    expect(await screen.findByRole("status")).toHaveTextContent(
      "it is on screen",
    );
  });
});
