// @vitest-environment jsdom

/** What main does of a press is `main/extensions/presses.test.ts`'s. */

import { anExtension } from "../model/ids.testKit.js";
import { ok } from "../model/result.js";
import { anExtensionStatus } from "../model/extensions/status.testKit";
import type { ExtensionAsk, ExtensionStatus } from "../model/extensions/status";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionPressedWire,
  ExtensionsSettingsApi,
} from "../ipc/extensions";
import {
  extensionMismatch,
  extensionStateWords,
} from "../model/extensionStanding";
import { ExtensionsGroup } from "./ExtensionsGroup";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";

afterEach(cleanup);

const config = testConfig({
  extensions: {
    "me/docker.devhub": {
      version: "v1.2.0",
      enabled: true,
      secrets: {},
      hosts: {},
    },
  },
});

const ASKS: readonly ExtensionAsk[] = [
  {
    role: "machine",
    runs: "ワークスペースのマシンで動く",
    items: [
      {
        text: "ワークスペースのマシンでコマンドを実行",
        capability: "terminal",
      },
      { text: "docker を実行" },
    ],
  },
];

const card = (name = "Docker") => screen.findByRole("region", { name });

const allowGroup = (tag: string, title = "Docker") =>
  screen.findByRole("group", { name: `${title} ${tag} の許可` });

const row = (patch: Partial<ExtensionStatus>): ExtensionStatus =>
  anExtensionStatus({
    repository: anExtension("me/docker.devhub"),
    state: "installed",
    title: "Docker",
    version: "v1.2.0",
    enabled: true,
    ...patch,
  });

const DOCKER = "me/docker.devhub";

/** Main, as the window hears it: `tell` says how the extensions stand now. */
function mainWith(
  rows: readonly ExtensionStatus[],
  pressed: Readonly<Record<string, ExtensionPressedWire>> = {},
) {
  const listeners = new Set<
    Parameters<ExtensionsSettingsApi["onExtensions"]>[0]
  >();
  let wire = { rows, pressed };
  const press = vi.fn<ExtensionsSettingsApi["press"]>(() => Promise.resolve());
  const api: ExtensionsSettingsApi = {
    onExtensions: (listener) => {
      listeners.add(listener);
      queueMicrotask(() => {
        listener(ok(wire));
      });
      return () => {
        listeners.delete(listener);
      };
    },
    look: vi.fn(() => Promise.resolve()),
    press,
    putAway: vi.fn(() => Promise.resolve()),
  };
  return {
    api,
    press,
    tell: (next: Partial<typeof wire>) => {
      wire = { ...wire, ...next };
      act(() => {
        for (const listener of listeners) listener(ok(wire));
      });
    },
  };
}

function open(patch: Partial<ExtensionStatus>, pressed?: ExtensionPressedWire) {
  const main = mainWith(
    [row(patch)],
    pressed === undefined ? {} : { [DOCKER]: pressed },
  );
  const change = vi.fn();
  const drawn = render(
    <ExtensionsGroup config={config} change={change} api={main.api} />,
  );
  return { ...main, ...drawn, change };
}

describe("Settings ▸ Extensions", () => {
  it("says each state in words", () => {
    expect(extensionStateWords(row({ state: "not-installed" }))).toBe(
      "未インストール",
    );
    expect(
      extensionStateWords(
        row({ state: "not-installed", installedTag: "v1.1.0" }),
      ),
    ).toBe("v1.1.0 がインストール済み（設定では v1.2.0）");
    expect(extensionStateWords(row({ state: "not-allowed" }))).toBe(
      "インストール済み・未許可のため実行されない",
    );
    expect(extensionStateWords(row({ runtime: { state: "running" } }))).toBe(
      "実行中",
    );
    expect(extensionStateWords(row({ runtime: { state: "failed" } }))).toBe(
      "失敗",
    );
    expect(extensionStateWords(row({ runtime: { state: "idle" } }))).toBe(
      "インストール済み・許可済み・使ったときに起動",
    );
    expect(extensionStateWords(row({ activation: ["startup"] }))).toBe(
      "インストール済み・許可済み・DevHub の起動時に起動",
    );
    expect(extensionStateWords(row({ activation: ["language:rust"] }))).toBe(
      "インストール済み・許可済み・rust のファイルを開いたときに起動",
    );
    expect(extensionStateWords(row({ enabled: false }))).toBe(
      "インストール済み・許可済み・オフ",
    );
  });

  it("says what does not match, and what its press will do", () => {
    expect(extensionMismatch(row({ state: "not-installed" }))).toEqual({
      needs: "install",
      chip: "未インストール",
      action: "v1.2.0 をインストールして許可",
    });
    expect(
      extensionMismatch(
        row({ state: "not-installed", installedTag: "v1.1.0" }),
      ),
    ).toEqual({
      needs: "install",
      chip: "版が異なる: v1.1.0 → v1.2.0",
      action: "v1.2.0 に更新して許可",
    });
    expect(extensionMismatch(row({ state: "not-allowed" }))).toEqual({
      needs: "allow",
      chip: "許可が必要",
      action: "v1.2.0 を許可",
    });
    expect(extensionMismatch(row({ state: "damaged" }))).toEqual({
      needs: "install",
      chip: "破損",
      action: "v1.2.0 を再インストールして許可",
    });
    expect(extensionMismatch(row({}))).toBeUndefined();
  });

  it("asks nothing of a page: it is opened and closed as a pane", async () => {
    open({});
    await screen.findByText(/使ったときに起動/u);
    expect(await card()).not.toHaveTextContent("ページの表示");
    expect(within(await card()).queryByRole("combobox")).toBeNull();
  });

  it("is the same card while main answers: its state line says it is reading, then the state", async () => {
    open({});
    expect(screen.getByRole("region", { name: DOCKER })).toHaveTextContent(
      "状態と権限を読み込み中…",
    );
    await screen.findByText(/使ったときに起動/u);
    expect(await card()).not.toHaveTextContent("読み込み中");
  });

  it("asks GitHub for newer releases as it opens", async () => {
    const { api } = open({});
    await card();
    expect(api.look).toHaveBeenCalledTimes(1);
  });

  it("installs on a press, shows what it asks for, and lets it run only on Allow", async () => {
    const { press, tell } = open({ state: "not-installed" });
    const install = { kind: "install", tag: "v1.2.0" } as const;
    expect(await card()).toHaveTextContent("未インストール");
    fireEvent.click(
      screen.getByRole("button", { name: "v1.2.0 をインストール" }),
    );
    expect(press.mock.calls).toEqual([
      [[{ repository: DOCKER, press: install }]],
    ]);
    tell({
      pressed: {
        [DOCKER]: { press: install, stands: "working", step: "install" },
      },
    });
    expect(within(await card()).getByRole("status")).toHaveTextContent(
      "v1.2.0 をインストール中…",
    );
    expect(
      screen.getByRole("button", { name: "v1.2.0 をインストール" }),
    ).toHaveAttribute("aria-busy", "true");
    tell({
      rows: [row({ state: "not-allowed", asks: ASKS })],
      pressed: {
        [DOCKER]: {
          press: install,
          stands: "asks",
          title: "Docker",
          asks: ASKS,
        },
      },
    });
    const asks = await allowGroup("v1.2.0");
    expect(asks).toHaveTextContent("Docker v1.2.0 の要求:");
    expect(asks).toHaveTextContent("権限（machine 2）");
    expect(asks).toHaveTextContent("ワークスペースのマシンでコマンドを実行");
    expect(asks).toHaveTextContent("docker を実行");
    expect(press).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(asks).getByRole("button", { name: "v1.2.0 を許可" }),
    );
    expect(press).toHaveBeenLastCalledWith([
      {
        repository: DOCKER,
        press: { kind: "allow", tag: "v1.2.0", newer: false },
      },
    ]);
    tell({ rows: [row({ runtime: { state: "idle" } })], pressed: {} });
    expect(await card()).toHaveTextContent(
      "インストール済み・許可済み・使ったときに起動",
    );
    expect(
      screen.queryByRole("group", { name: "Docker v1.2.0 の許可" }),
    ).not.toBeInTheDocument();
  });

  it("offers Allow for a version installed and not allowed, with what it asks for", async () => {
    const { press } = open({ state: "not-allowed", asks: ASKS });
    const asks = await allowGroup("v1.2.0");
    expect(asks).toHaveTextContent("docker を実行");
    expect(asks).toHaveTextContent("ワークスペースのマシンで動く");
    expect(
      screen.queryByRole("button", { name: "今はしない" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(asks).getByRole("button", { name: "v1.2.0 を許可" }),
    );
    expect(press).toHaveBeenCalledWith([
      {
        repository: DOCKER,
        press: { kind: "allow", tag: "v1.2.0", newer: false },
      },
    ]);
  });

  it("draws every thing declared under what is asked, however many", async () => {
    const details = Array.from(
      { length: 300 },
      (_, at) => `~/f${String(at)} を読む`,
    );
    open({
      state: "not-allowed",
      asks: [
        {
          role: "ui",
          runs: "このマシンで動く",
          items: [{ text: "ファイルを扱う", capability: "host.fs", details }],
        },
      ],
    });
    const asks = await allowGroup("v1.2.0");
    for (const detail of details)
      expect(within(asks).getByText(detail)).toBeInTheDocument();
  });

  it("updates to a newer release: what is pressed says it is newer, installed and allowed", async () => {
    const { press, tell, api, change } = open({ available: "v1.3.0" });
    const install = { kind: "install", tag: "v1.3.0", newer: true } as const;
    await screen.findByText("v1.3.0 が利用可能");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect(press).toHaveBeenLastCalledWith([
      { repository: DOCKER, press: install },
    ]);
    tell({
      pressed: {
        [DOCKER]: {
          press: install,
          stands: "asks",
          title: "Docker",
          asks: ASKS,
        },
      },
    });
    const asks = await allowGroup("v1.3.0");
    expect(asks).toHaveTextContent('version = "v1.3.0"');
    fireEvent.click(within(asks).getByRole("button", { name: "今はしない" }));
    expect(api.putAway).toHaveBeenCalledWith(DOCKER);
    fireEvent.click(
      within(asks).getByRole("button", { name: "v1.3.0 を許可" }),
    );
    expect(press).toHaveBeenLastCalledWith([
      {
        repository: DOCKER,
        press: { kind: "allow", tag: "v1.3.0", newer: true },
      },
    ]);
    // The settings are main's to write, with the rest of the press.
    expect(change).not.toHaveBeenCalled();
  });

  it("offers Update to a declared version other than the one installed", async () => {
    open({ state: "not-installed", installedTag: "v1.1.0" });
    expect(
      await screen.findByRole("button", { name: "v1.2.0 に更新" }),
    ).toBeInTheDocument();
  });

  it("says why a press was refused, however long ago the window was opened, and Retry presses it again", async () => {
    const install = { kind: "install", tag: "v1.2.0" } as const;
    const { press } = open(
      { state: "not-installed" },
      { press: install, stands: "failed", reason: "the tag was moved" },
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the tag was moved",
    );
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(press).toHaveBeenCalledWith([
      { repository: DOCKER, press: install },
    ]);
  });

  it("shows a failed part's reason, and Retry starts it again", async () => {
    const { press } = open({
      runtime: { state: "failed", message: "the machine part exited 1" },
    });
    expect(
      await screen.findByText("the machine part exited 1"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(press).toHaveBeenCalledWith([
      { repository: DOCKER, press: { kind: "restart" } },
    ]);
  });

  it("lists the manifest's problems with the person's settings", async () => {
    open({ problems: ["settings.interval: not an integer"] });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "settings.interval",
    );
  });
});

describe("the Settings window's Extensions screen", () => {
  it("is its own screen, and main can open the window at it", async () => {
    const { client } = testClient(config);
    let show: ((section: "Extensions") => void) | undefined;
    render(
      <SettingsApp
        client={{
          ...client,
          extensions: mainWith([row({ state: "not-installed" })]).api,
          onShowSection: (listener) => {
            show = listener;
            return () => undefined;
          },
        }}
      />,
    );
    const tab = await screen.findByRole("tab", { name: "拡張機能" });
    expect(tab).toHaveAttribute("aria-selected", "false");
    show?.("Extensions");
    await waitFor(() => {
      expect(tab).toHaveAttribute("aria-selected", "true");
    });
    expect(
      await screen.findByRole("button", { name: "v1.2.0 をインストール" }),
    ).toBeInTheDocument();
  });
});

describe("Settings ▸ Extensions, what does not match the settings", () => {
  const three = testConfig({
    extensions: {
      "me/fine.devhub": {
        version: "v1.0.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
      "me/new.devhub": {
        version: "v0.9.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
      "me/old.devhub": {
        version: "v0.9.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
      "me/waits.devhub": {
        version: "v2.0.0",
        enabled: true,
        secrets: {},
        hosts: {},
      },
    },
  });
  const rows = (): ExtensionStatus[] => [
    row({
      repository: anExtension("me/fine.devhub"),
      title: "Fine",
      version: "v1.0.0",
    }),
    row({
      repository: anExtension("me/new.devhub"),
      title: "New",
      version: "v0.9.0",
      state: "not-installed",
    }),
    row({
      repository: anExtension("me/old.devhub"),
      title: "Old",
      version: "v0.9.0",
      state: "not-installed",
      installedTag: "v0.7.0",
    }),
    row({
      repository: anExtension("me/waits.devhub"),
      title: "Waits",
      version: "v2.0.0",
      state: "not-allowed",
      asks: ASKS,
    }),
    row({
      repository: anExtension("me/stray.devhub"),
      title: undefined,
      version: "v3.0.0",
      state: "not-in-settings",
      enabled: false,
    }),
  ];

  it("names an untitled one by its repository once, not again under it", async () => {
    const bare = testConfig({
      extensions: {
        "me/bare.devhub": {
          version: "v1.0.0",
          enabled: true,
          secrets: {},
          hosts: {},
        },
      },
    });
    render(
      <ExtensionsGroup
        config={bare}
        change={vi.fn()}
        api={
          mainWith([
            row({
              repository: anExtension("me/bare.devhub"),
              title: undefined,
              version: "v1.0.0",
              state: "not-installed",
            }),
          ]).api
        }
      />,
    );
    await card("me/bare.devhub");
    // In the block and in its card, and not a third time under either.
    expect(document.querySelectorAll('[title="me/bare.devhub"]')).toHaveLength(
      2,
    );
    expect(await card("me/bare.devhub")).toHaveTextContent(
      /^me\/bare\.devhubv1\.0\.0未インストール/u,
    );
  });

  const installedIn = (of: readonly ExtensionStatus[], name: string) =>
    of.map((one) =>
      one.repository === name
        ? { ...one, state: "installed" as const, installedTag: undefined }
        : one,
    );

  const all = () =>
    screen.getByRole("button", { name: "すべてインストール／更新" });

  it("lists them first with what is wrong and what the press does, and Install / update all installs and allows each in turn, in place", async () => {
    const main = mainWith(rows());
    const { container } = render(
      <ExtensionsGroup config={three} change={vi.fn()} api={main.api} />,
    );
    await card("New");
    const block = container.querySelector("[data-extension-sync]")!;
    expect(block).toHaveTextContent(
      "settings.toml の指定と異なる拡張機能が 3 件あります",
    );
    const items = [...container.querySelectorAll("[data-sync-item]")].map(
      (one) => [
        one.getAttribute("data-sync-item"),
        one.querySelector(".mac-badge")?.textContent,
        one.querySelector(".sf-extension-sync-what")?.textContent,
      ],
    );
    expect(items).toEqual([
      ["me/new.devhub", "未インストール", "v0.9.0 をインストールして許可"],
      ["me/old.devhub", "版が異なる: v0.7.0 → v0.9.0", "v0.9.0 に更新して許可"],
      ["me/waits.devhub", "許可が必要", "v2.0.0 を許可"],
    ]);
    // What one installed asks for is there already, folded.
    const waits = container.querySelector(
      '[data-sync-item="me/waits.devhub"]',
    )!;
    expect(waits.querySelector("details")).not.toHaveAttribute("open");
    expect(waits).toHaveTextContent("権限（machine 2）");
    // The mismatched first, the one not in settings last.
    expect(
      [...container.querySelectorAll("[data-extension]")].map((one) =>
        one.getAttribute("data-extension"),
      ),
    ).toEqual([
      "me/new.devhub",
      "me/old.devhub",
      "me/waits.devhub",
      "me/fine.devhub",
    ]);
    expect(
      container.querySelector('[data-not-in-settings="me/stray.devhub"]'),
    ).toHaveTextContent("v3.0.0: 設定になし");
    expect(main.press).not.toHaveBeenCalled();
    expect(all()).not.toHaveAttribute("aria-busy");
    fireEvent.click(all());
    // One act: these, at the versions that are on screen.
    const match = (tag: string) => ({ kind: "match" as const, tag });
    expect(main.press.mock.calls).toEqual([
      [
        [
          { repository: "me/new.devhub", press: match("v0.9.0") },
          { repository: "me/old.devhub", press: match("v0.9.0") },
          { repository: "me/waits.devhub", press: match("v2.0.0") },
        ],
      ],
    ]);
    const waiting = (tag: string) => ({
      press: match(tag),
      stands: "waiting" as const,
    });
    main.tell({
      pressed: {
        "me/new.devhub": {
          press: match("v0.9.0"),
          stands: "working",
          step: "install",
        },
        "me/old.devhub": waiting("v0.9.0"),
        "me/waits.devhub": waiting("v2.0.0"),
      },
    });
    const first = container.querySelector('[data-sync-item="me/new.devhub"]')!;
    expect(first).toHaveTextContent("v0.9.0 をインストール中…");
    expect(
      container.querySelector('[data-sync-item="me/waits.devhub"]'),
    ).toHaveTextContent("待機中: v2.0.0 を許可");
    expect(all()).toHaveAttribute("aria-busy", "true");
    expect(all()).toHaveAccessibleDescription(/処理中/u);
    expect(block).toHaveTextContent("（1 / 3 件目）");
    // One done is said for as long as the others go on.
    main.tell({
      rows: installedIn(rows(), "me/new.devhub"),
      pressed: {
        "me/new.devhub": { press: match("v0.9.0"), stands: "done" },
        "me/old.devhub": {
          press: match("v0.9.0"),
          stands: "failed",
          reason: "v0.9.0 asks for more than before",
        },
        "me/waits.devhub": {
          press: match("v2.0.0"),
          stands: "working",
          step: "allow",
        },
      },
    });
    expect(
      container.querySelector('[data-sync-item="me/new.devhub"]'),
    ).toHaveTextContent("v0.9.0 をインストールして許可しました");
    expect(block).toHaveTextContent("（3 / 3 件目）");
    main.tell({
      rows: installedIn(
        installedIn(rows(), "me/new.devhub"),
        "me/waits.devhub",
      ),
      pressed: {
        "me/old.devhub": {
          press: match("v0.9.0"),
          stands: "failed",
          reason: "v0.9.0 asks for more than before",
        },
      },
    });
    await waitFor(() => {
      expect(all()).not.toHaveAttribute("aria-busy");
    });
    // What matches now is gone from the block; what failed stays, as it is now,
    // with its sentence.
    await waitFor(() => {
      expect(
        [...container.querySelectorAll("[data-sync-item]")].map((one) =>
          one.getAttribute("data-sync-item"),
        ),
      ).toEqual(["me/old.devhub"]);
    });
    const old = container.querySelector('[data-sync-item="me/old.devhub"]')!;
    expect(old).toHaveTextContent("版が異なる");
    expect(old).toHaveTextContent("v0.9.0 asks for more than before");
    expect(block).toHaveTextContent(
      "settings.toml の指定と異なる拡張機能が 1 件あります",
    );
    expect(await card("New")).toHaveTextContent(
      "インストール済み・許可済み・使ったときに起動",
    );
  });

  it("follows the rows, not the press: a change from elsewhere takes a row out of the block, and the last takes the block", async () => {
    const main = mainWith(rows());
    const { container } = render(
      <ExtensionsGroup config={three} change={vi.fn()} api={main.api} />,
    );
    await card("New");
    let now: readonly ExtensionStatus[] = rows();
    expect(container.querySelectorAll("[data-sync-item]")).toHaveLength(3);
    now = installedIn(now, "me/new.devhub");
    main.tell({ rows: now });
    expect(container.querySelectorAll("[data-sync-item]")).toHaveLength(2);
    for (const name of ["me/old.devhub", "me/waits.devhub"])
      now = installedIn(now, name);
    main.tell({ rows: now });
    expect(
      container.querySelector("[data-extension-sync]"),
    ).not.toBeInTheDocument();
  });

  it("has no such list when everything matches", async () => {
    open({});
    await screen.findByText(/使ったときに起動/u);
    expect(
      screen.queryByRole("button", { name: "すべてインストール／更新" }),
    ).not.toBeInTheDocument();
  });
});
