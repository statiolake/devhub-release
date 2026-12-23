// @vitest-environment jsdom

/**
 * A link's right-click menu, wherever the conversation's renderer draws one:
 * a `devhub:` chip (Open, Copy Link, Copy Markdown Link), a file path (Open,
 * Copy Path, Copy Link), a URL (the two browsers, Copy Link), a picture
 * (Open, Copy Image, Save Image…) — and the same from the keyboard:
 * Shift+F10 or the menu key on the focused link, ⌘C for its link. A
 * link to an HTML file on this Mac also offers the two browsers
 * (`model/fileOpeners.ts`).
 */

import { aWorkspaceId } from "../../model/ids.testKit";
import { sshHost, workspaceRoot } from "../../model/location";
import { taskId } from "../../model/orchestrationIds";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinkPlaces } from "../../model/devhubLink";
import { ConversationActionsProvider } from "./ConversationContext";
import { DevhubLinksProvider, type DevhubLinkActs } from "./DevhubLink";
import { ImageStrip } from "./EntryParts";
import { fileDevhubLink, isMenuKey } from "./linkMenu";
import { Markdown } from "./Markdown";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import { fakeActions } from "./surface.testKit";
import { AgentCwdProvider } from "./ConversationContext";

afterEach(() => {
  cleanup();
});

const PLACES: LinkPlaces = {
  workspaces: [],
  tasks: [{ id: taskId(3), title: "列追加の作業" }],
  escalations: [],
  orchestrator: true,
};

function drawn(source: string, choose?: string) {
  const actions = fakeActions({
    showContextMenu: vi.fn(() => Promise.resolve(choose)),
    resolvePaths: vi.fn((cwd: string | undefined, paths: readonly string[]) =>
      Promise.resolve(
        paths.map((path) =>
          `${cwd ?? ""}/${path}` === "/w/app/src/a.ts"
            ? "/w/app/src/a.ts"
            : null,
        ),
      ),
    ),
  });
  const links: DevhubLinkActs = {
    places: PLACES,
    navigate: vi.fn(() => Promise.resolve()),
    sessionAgent: vi.fn(() => Promise.resolve(null)),
    closed: vi.fn(() => Promise.resolve(null)),
    reportFailure: vi.fn(),
    copyLink: vi.fn(() => Promise.resolve()),
    showContextMenu: vi.fn(() => Promise.resolve(choose)),
  };
  render(
    <DevhubLinksProvider value={links}>
      <ConversationActionsProvider value={actions}>
        <PathLinksProvider
          value={new PathLinks(actions.resolvePaths, actions.reportFailure)}
        >
          <AgentCwdProvider value="/w/app">
            <Markdown source={source} streaming={false} />
          </AgentCwdProvider>
        </PathLinksProvider>
      </ConversationActionsProvider>
    </DevhubLinksProvider>,
  );
  return { actions, links };
}

function labels(show: unknown): readonly string[] {
  const calls = (
    show as { mock: { calls: [{ items: { label: string }[] }][] } }
  ).mock.calls;
  return calls.at(-1)![0].items.map((item) => item.label);
}

describe("a link's menu", () => {
  it("on a devhub: chip: Open, Copy Link, Copy Markdown Link — copied by main", async () => {
    const { links } = drawn("[t](devhub:task/3)", "copy_markdown_link");
    const chip = document.querySelector<HTMLElement>("button.mac-place-chip")!;
    fireEvent.contextMenu(chip, { clientX: 5, clientY: 6 });
    await waitFor(() => {
      expect(links.copyLink).toHaveBeenCalledWith("devhub:task/3", true);
    });
    expect(labels(links.showContextMenu)).toEqual([
      "開く",
      "リンクをコピー",
      "Markdown リンクをコピー",
    ]);
  });

  it("on a file path: Open, Copy Path, Copy Link", async () => {
    const { actions } = drawn("see `src/a.ts:12`", "copy-path");
    const link = await screen.findByTitle(
      "/w/app/src/a.ts:12 をエディタで開く",
    );
    fireEvent.contextMenu(link, { clientX: 1, clientY: 1 });
    await waitFor(() => {
      expect(actions.copyText).toHaveBeenCalledWith("/w/app/src/a.ts");
    });
    expect(labels(actions.showContextMenu)).toEqual([
      "開く",
      "パスをコピー",
      "リンクをコピー",
    ]);
  });

  it("on a Markdown link to a file: the file main finds, as a devhub:file link", async () => {
    const { actions } = drawn("[a](src/a.ts#L12)", "copy-link");
    fireEvent.contextMenu(await screen.findByRole("link", { name: "a" }), {
      clientX: 1,
      clientY: 1,
    });
    await waitFor(() => {
      expect(actions.copyText).toHaveBeenCalled();
    });
    expect(await vi.mocked(actions.copyText).mock.calls[0]![0]).toBe(
      "devhub:file/w/app/src/a.ts:12",
    );
  });

  it("on a link looked for when it is followed: a copy of no file says there is none", async () => {
    const actions = fakeActions({
      showContextMenu: vi.fn(() => Promise.resolve("copy-path")),
    });
    // Outside any conversation's `PathLinks`: nothing looked for it before.
    render(
      <ConversationActionsProvider value={actions}>
        <AgentCwdProvider value="/w/app">
          <Markdown source="[a](src/a.ts)" streaming={false} />
        </AgentCwdProvider>
      </ConversationActionsProvider>,
    );
    fireEvent.contextMenu(screen.getByRole("link", { name: "a" }), {
      clientX: 1,
      clientY: 1,
    });
    await waitFor(() => {
      expect(actions.reportFailure).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: "file_not_found" }),
      );
    });
    expect(actions.copyText).toHaveBeenCalledOnce();
  });

  it("on a URL: the two browsers, Copy Link", async () => {
    const { actions } = drawn(
      "[PR](https://github.com/acme/app/pull/1)",
      "open-in-builtin-browser",
    );
    fireEvent.contextMenu(screen.getByText("PR"), { clientX: 1, clientY: 1 });
    await waitFor(() => {
      expect(actions.openLink).toHaveBeenCalledWith(
        "https://github.com/acme/app/pull/1",
        "builtin",
      );
    });
    expect(labels(actions.showContextMenu)).toEqual([
      "内蔵ブラウザで開く",
      "システムブラウザで開く",
      "リンクをコピー",
    ]);
  });

  it("on a URL: システムブラウザで開く hands it to the system browser", async () => {
    const { actions } = drawn(
      "[PR](https://github.com/acme/app/pull/1)",
      "open-in-system-browser",
    );
    fireEvent.contextMenu(screen.getByText("PR"), { clientX: 1, clientY: 1 });
    await waitFor(() => {
      expect(actions.openLink).toHaveBeenCalledWith(
        "https://github.com/acme/app/pull/1",
        "system",
      );
    });
  });

  it("leaves a right-click on selected text to the page", () => {
    const { actions } = drawn("[PR](https://example.com/)");
    const link = screen.getByText("PR");
    const range = document.createRange();
    range.selectNodeContents(link);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.contextMenu(link);
    expect(actions.showContextMenu).not.toHaveBeenCalled();
    window.getSelection()!.removeAllRanges();
  });
});

describe("from the keyboard", () => {
  it("opens the menu under the focused link with Shift+F10 or the menu key", () => {
    const { actions } = drawn("[PR](https://example.com/)");
    const link = screen.getByText("PR");
    fireEvent.keyDown(link, { key: "F10", shiftKey: true });
    fireEvent.keyDown(link, { key: "ContextMenu" });
    expect(actions.showContextMenu).toHaveBeenCalledTimes(2);
    expect(isMenuKey({ key: "F10", shiftKey: false })).toBe(false);
  });

  it("copies the focused link's link with ⌘C when nothing is selected", async () => {
    const { links } = drawn("[t](devhub:task/3)");
    const chip = document.querySelector<HTMLElement>("button.mac-place-chip")!;
    fireEvent.keyDown(chip, { key: "c", metaKey: true });
    await waitFor(() => {
      expect(links.copyLink).toHaveBeenCalledWith("devhub:task/3", false);
    });
  });
});

describe("a picture's menu", () => {
  it("is Open, Copy Image, Save Image… on its thumbnail; Open shows it large", async () => {
    const actions = fakeActions({
      showContextMenu: vi.fn(() => Promise.resolve("open")),
    });
    render(
      <ConversationActionsProvider value={actions}>
        <ImageStrip
          images={[
            {
              mediaType: "image/png",
              label: "shot.png",
              source: { kind: "data", base64: "iVBORw0KGgo=" },
            },
          ]}
          captions={["staging"]}
        />
      </ConversationActionsProvider>,
    );
    const thumbnail = document.querySelector<HTMLElement>(
      ".conversation-image-open",
    )!;
    expect(thumbnail).toHaveAccessibleName("staging を開く");
    fireEvent.contextMenu(thumbnail, { clientX: 2, clientY: 3 });
    expect(
      await screen.findByRole("dialog", { name: "staging" }),
    ).toBeVisible();
    expect(labels(actions.showContextMenu)).toEqual([
      "開く",
      "画像をコピー",
      "画像を保存…",
    ]);
  });
});

describe("a file's devhub: link", () => {
  it("carries its line, and its column past the first", () => {
    expect(fileDevhubLink("/w/a b.ts", undefined)).toBe(
      "devhub:file/w/a%20b.ts",
    );
    expect(
      fileDevhubLink("/w/a.ts", { kind: "line", line: 12, column: 1 }),
    ).toBe("devhub:file/w/a.ts:12");
    expect(
      fileDevhubLink("/w/a.ts", { kind: "line", line: 12, column: 4 }),
    ).toBe("devhub:file/w/a.ts:12:4");
    expect(fileDevhubLink("/w/a.ts", { kind: "lines", from: 3, to: 9 })).toBe(
      "devhub:file/w/a.ts:3",
    );
  });
});

describe("a link to an HTML file", () => {
  const HTML = "/w/app/out/report.html";

  function drawnHtml(
    source: string,
    options: {
      readonly choose?: string;
      readonly here: boolean;
      readonly local?: boolean;
    },
  ) {
    const openFileIn = vi.fn(() => Promise.resolve());
    const openChipFileIn = vi.fn(() => Promise.resolve());
    const actions = fakeActions({
      showContextMenu: vi.fn(() => Promise.resolve(options.choose)),
      resolvePaths: vi.fn((cwd: string | undefined, paths: readonly string[]) =>
        Promise.resolve(
          paths.map((path) => {
            const full = path.startsWith("/") ? path : `${cwd ?? ""}/${path}`;
            return full === HTML || full === "/w/app/src/a.ts" ? full : null;
          }),
        ),
      ),
      ...(options.here ? { openFileIn } : {}),
    });
    const links: DevhubLinkActs = {
      places: {
        ...PLACES,
        workspaces: [
          {
            id: aWorkspaceId("W"),
            label: "app",
            root: workspaceRoot("/w/app"),
            location:
              options.local === false
                ? { kind: "ssh", host: sshHost("box") }
                : { kind: "local" },
            agents: [],
          },
        ],
      },
      navigate: vi.fn(() => Promise.resolve()),
      sessionAgent: vi.fn(() => Promise.resolve(null)),
      closed: vi.fn(() => Promise.resolve(null)),
      reportFailure: vi.fn(),
      copyLink: vi.fn(() => Promise.resolve()),
      showContextMenu: vi.fn(() => Promise.resolve(options.choose)),
      openFileIn: openChipFileIn,
    };
    render(
      <DevhubLinksProvider value={links}>
        <ConversationActionsProvider value={actions}>
          <PathLinksProvider
            value={new PathLinks(actions.resolvePaths, actions.reportFailure)}
          >
            <AgentCwdProvider value="/w/app">
              <Markdown source={source} streaming={false} />
            </AgentCwdProvider>
          </PathLinksProvider>
        </ConversationActionsProvider>
      </DevhubLinksProvider>,
    );
    return { actions, links, openFileIn, openChipFileIn };
  }

  const THREE = [
    "エディタで開く",
    "内蔵ブラウザで開く",
    "システムブラウザで開く",
    "パスをコピー",
    "リンクをコピー",
  ];

  it("offers the Editor and both browsers on a path in the prose", async () => {
    const { actions } = drawnHtml("wrote `out/report.html:3`", { here: true });
    fireEvent.contextMenu(
      await screen.findByTitle(`${HTML}:3 をエディタで開く`),
      { clientX: 1, clientY: 1 },
    );
    await waitFor(() => {
      expect(labels(actions.showContextMenu)).toEqual(THREE);
    });
  });

  it("opens it in the built-in browser by its absolute path", async () => {
    const { actions, openFileIn } = drawnHtml("wrote `out/report.html`", {
      here: true,
      choose: "open-in-builtin-browser",
    });
    fireEvent.contextMenu(
      await screen.findByTitle(`${HTML} をエディタで開く`),
      {
        clientX: 1,
        clientY: 1,
      },
    );
    await waitFor(() => {
      expect(openFileIn).toHaveBeenCalledWith(HTML, "builtin");
    });
    expect(actions.openFile).not.toHaveBeenCalled();
  });

  it("opens a Markdown link's target in the system browser", async () => {
    const { openFileIn } = drawnHtml("[the report](out/report.html)", {
      here: true,
      choose: "open-in-system-browser",
    });
    fireEvent.contextMenu(
      await screen.findByRole("link", { name: "the report" }),
      { clientX: 1, clientY: 1 },
    );
    await waitFor(() => {
      expect(openFileIn).toHaveBeenCalledWith(HTML, "system");
    });
  });

  it("keeps a click in the Editor", async () => {
    const { actions, openFileIn } = drawnHtml("wrote `out/report.html`", {
      here: true,
    });
    fireEvent.click(await screen.findByTitle(`${HTML} をエディタで開く`));
    await waitFor(() => {
      expect(actions.openFile).toHaveBeenCalledWith(HTML, undefined);
    });
    expect(openFileIn).not.toHaveBeenCalled();
  });

  it("offers only the usual items for another file", async () => {
    const { actions } = drawnHtml("see `src/a.ts`", { here: true });
    fireEvent.contextMenu(
      await screen.findByTitle("/w/app/src/a.ts をエディタで開く"),
      { clientX: 1, clientY: 1 },
    );
    await waitFor(() => {
      expect(labels(actions.showContextMenu)).toEqual([
        "開く",
        "パスをコピー",
        "リンクをコピー",
      ]);
    });
  });

  it("offers no browser where the conversation's files are on another machine", async () => {
    const { actions } = drawnHtml("wrote `out/report.html`", { here: false });
    fireEvent.contextMenu(
      await screen.findByTitle(`${HTML} をエディタで開く`),
      {
        clientX: 1,
        clientY: 1,
      },
    );
    await waitFor(() => {
      expect(labels(actions.showContextMenu)).toEqual([
        "開く",
        "パスをコピー",
        "リンクをコピー",
      ]);
    });
  });

  it("on a devhub:file chip: the browsers for a Workspace on this Mac, in its browser", async () => {
    const { links, openChipFileIn } = drawnHtml(
      "[r](devhub:file/w/app/out/report.html)",
      { here: true, choose: "open-in-builtin-browser" },
    );
    fireEvent.contextMenu(
      document.querySelector<HTMLElement>("button.mac-place-chip")!,
      { clientX: 1, clientY: 1 },
    );
    await waitFor(() => {
      expect(openChipFileIn).toHaveBeenCalledWith(HTML, "builtin", "W");
    });
    expect(labels(links.showContextMenu)).toEqual([
      "エディタで開く",
      "内蔵ブラウザで開く",
      "システムブラウザで開く",
      "リンクをコピー",
      "Markdown リンクをコピー",
    ]);
  });

  it("on a devhub:file chip of a Workspace on another machine: none", async () => {
    const { links } = drawnHtml("[r](devhub:file/w/app/out/report.html)", {
      here: true,
      local: false,
    });
    fireEvent.contextMenu(
      document.querySelector<HTMLElement>("button.mac-place-chip")!,
      { clientX: 1, clientY: 1 },
    );
    await waitFor(() => {
      expect(labels(links.showContextMenu)).toEqual([
        "開く",
        "リンクをコピー",
        "Markdown リンクをコピー",
      ]);
    });
  });
});
