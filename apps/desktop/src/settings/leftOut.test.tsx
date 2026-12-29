// @vitest-environment jsdom

/** The entries of the file DevHub runs without, as Settings says them. */

import type { SettingsSnapshotWire } from "../ipc/settings";
import type { ConfigDiagnostic } from "../model/configError";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsApp } from "./SettingsApp";
import {
  testClient,
  testConfig,
  testSnapshot,
  toldSettings,
} from "./settings.testKit";

afterEach(cleanup);

const LEFT_OUT: readonly ConfigDiagnostic[] = [
  {
    code: "unknown_key",
    path: ["general", "colour"],
    deletes: [["general", "colour"]],
  },
  {
    code: "invalid_type",
    path: ["terminal", "agent_access"],
    deletes: [["terminal", "agent_access"]],
  },
  {
    code: "invalid_profile_kind",
    path: ["agent_profiles", 1, "kind"],
    entry: ["agent_profiles", 1],
  },
];

async function open(
  leftOut: readonly ConfigDiagnostic[] = LEFT_OUT,
  loosens: SettingsSnapshotWire["loosens"] = [],
) {
  const { client, deletions, saves, chosen, resets } = testClient(testConfig());
  let left = leftOut;
  const told = toldSettings(() => ({
    ...testSnapshot(testConfig()),
    leftOut: left,
    loosens,
  }));
  render(
    <SettingsApp
      client={{
        ...client,
        onSnapshot: told.onSnapshot,
        change: async (change) => {
          await client.change(change);
          if (change.kind === "deleteLeftOut") left = [];
          return told.answer();
        },
      }}
    />,
  );
  await screen.findByRole("tab", { name: "詳細" });
  return { deletions, saves, chosen, resets };
}

/** `open`, at 詳細: its rows. */
async function openAdvanced(...given: Parameters<typeof open>) {
  const heard = await open(...given);
  fireEvent.click(screen.getByRole("tab", { name: "詳細" }));
  const heading = await screen.findByRole("heading", {
    name: "settings.toml で使っていない項目",
  });
  return { ...heard, rows: within(heading.parentElement!) };
}

const notice = () => document.querySelector("[data-page-notice]");

describe("an entry of settings.toml DevHub does not use", () => {
  it("is said over no screen of Settings: the window's notice said it, and 詳細 lists it", async () => {
    await open();
    expect(notice()).toBeNull();
  });

  it("is a row of 詳細, where one that can be is deleted", async () => {
    const { deletions } = await open();
    fireEvent.click(screen.getByRole("tab", { name: "詳細" }));
    const heading = await screen.findByRole("heading", {
      name: "settings.toml で使っていない項目",
    });
    const rows = within(heading.parentElement!);
    expect(rows.getByText("agent_profiles[1]")).toBeInTheDocument();
    expect(
      rows
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["general.colour を削除", "terminal.agent_access を削除"]);
    fireEvent.click(rows.getByRole("button", { name: /general\.colour/u }));
    await waitFor(() => {
      expect(deletions).toEqual(["general.colour"]);
    });
    // The file has none now: they are said no more.
    await waitFor(() => {
      expect(heading).not.toBeInTheDocument();
    });
  });

  it("stops no change made in Settings", async () => {
    const { saves } = await open();
    const before = testConfig().general.notify_sound;
    fireEvent.click(screen.getByRole("switch", { name: "サウンドを鳴らす" }));
    await waitFor(() => {
      expect(saves).toHaveLength(1);
    });
    expect(saves[0]!.general.notify_sound).toBe(!before);
    // What the save says is the page's own settings, not the entries.
    expect(saves[0]).toEqual({
      ...testConfig(),
      general: { ...testConfig().general, notify_sound: !before },
    });
  });

  it("is named by the question of a reset whose page shows its setting, and by no other", async () => {
    await open([
      LEFT_OUT[0]!,
      {
        code: "invalid_type",
        path: ["general", "notify_sound"],
        deletes: [["general", "notify_sound"]],
      },
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: /をデフォルトに戻す/u }),
    );
    const question = await screen.findByText(/元に戻せません/u);
    // Not `general.colour`: no row shows it, so 詳細 alone offers to delete it.
    expect(question).toHaveTextContent(
      "DevHub が使っていない general.notify_sound もファイルから削除します。",
    );
    // It loosens nothing, and takes no more than the key.
    expect(screen.queryByText(/今より広くなります/u)).toBeNull();
    expect(screen.queryByText(/次の内容は、なくなります/u)).toBeNull();
  });

  it("is deleted after a question where that allows more than now, which says what it is and what it becomes", async () => {
    const line = 'terminal.agent_access: [] → [ "read", "type" ]';
    const { rows, deletions } = await openAdvanced([
      {
        code: "invalid_type",
        path: ["terminal", "agent_access"],
        deletes: [["terminal", "agent_access"]],
        loosens: [line],
      },
    ]);
    const remove = () =>
      fireEvent.click(rows.getByRole("button", { name: /を削除$/u }));
    remove();
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent(
      "terminal.agent_access を削除しますか？",
    );
    expect(question).toHaveTextContent("次の許可は、今より広くなります");
    expect(within(question).getByText(line)).toBeInTheDocument();
    expect(question).not.toHaveTextContent("なくなります");
    // Not answered yes: nothing goes.
    fireEvent.click(
      within(question).getByRole("button", { name: "キャンセル" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(deletions).toEqual([]);
    remove();
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "削除",
      }),
    );
    await waitFor(() => {
      expect(deletions).toEqual(["terminal.agent_access"]);
    });
  });

  it("is deleted after a question where it is more than a value, which shows what goes", async () => {
    const goes = [
      'keybindings."<D-j>" = "show_terminal"',
      'keybindings."<D-k>" = "x"',
    ];
    const { rows, deletions } = await openAdvanced([
      {
        code: "invalid_type",
        path: ["keybindings"],
        deletes: [["keybindings"]],
        goes,
      },
    ]);
    fireEvent.click(rows.getByRole("button", { name: "keybindings を削除" }));
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent(
      "settings.toml に書いた次の内容は、なくなります。",
    );
    for (const line of goes)
      expect(within(question).getByText(line)).toBeInTheDocument();
    expect(question).not.toHaveTextContent("許可");
    expect(deletions).toEqual([]);
    fireEvent.click(within(question).getByRole("button", { name: "削除" }));
    await waitFor(() => {
      expect(deletions).toEqual(["keybindings"]);
    });
  });

  it("is replaced with the value in force, where it has one, at a press", async () => {
    const { rows, saves, chosen } = await openAdvanced([
      ...LEFT_OUT,
      {
        code: "invalid_web_host",
        path: ["web", "host"],
        deletes: [["web", "host"]],
        now: '"127.0.0.1"',
      },
    ]);
    expect(rows.getAllByRole("button", { name: /今の値に置き換え/u })).toEqual([
      rows.getByRole("button", { name: "web.host を今の値に置き換え" }),
    ]);
    fireEvent.click(
      rows.getByRole("button", { name: "web.host を今の値に置き換え" }),
    );
    await waitFor(() => {
      expect(chosen).toEqual(["web.host"]);
    });
    // The settings as they are: it changes nothing in force.
    expect(saves).toEqual([testConfig()]);
  });

  it("and what a reset would loosen are in its question, of the screen showing only", async () => {
    const mine = 'agents.agent_access: [] → [ "read" ]';
    const others = 'terminal.remote_clipboard_read: "deny" → "ask"';
    const goes = "general.notify_sound = [ true ]";
    const { resets } = await open(
      [
        {
          code: "invalid_type",
          path: ["general", "notify_sound"],
          deletes: [["general", "notify_sound"]],
          goes: [goes],
        },
      ],
      [
        { path: ["agents", "agent_access"], line: mine },
        { path: ["terminal", "remote_clipboard_read"], line: others },
      ],
    );
    fireEvent.click(
      screen.getByRole("button", { name: /をデフォルトに戻す/u }),
    );
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent("今より広くなります");
    expect(within(question).getByText(mine)).toBeInTheDocument();
    expect(within(question).getByText(goes)).toBeInTheDocument();
    expect(within(question).queryByText(others)).toBeNull();
    expect(resets).toEqual([]);
    fireEvent.click(
      within(question).getByRole("button", { name: "デフォルトに戻す" }),
    );
    await waitFor(() => {
      expect(resets).toHaveLength(1);
    });
  });
});

describe("a settings file by a name DevHub no longer reads", () => {
  it("stands in 詳細 with where it is and what to do", async () => {
    const path = "/home/user/.config/devhub/settings.local.toml";
    const { client } = testClient(testConfig());
    render(
      <SettingsApp
        client={{
          ...client,
          onSnapshot: toldSettings(() => ({
            ...testSnapshot(testConfig()),
            unreadFiles: [path],
          })).onSnapshot,
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("tab", { name: "詳細" }));
    const heading = await screen.findByRole("heading", {
      name: "読んでいない設定ファイル",
    });
    const rows = within(heading.parentElement!);
    expect(rows.getByText(path)).toBeInTheDocument();
    expect(rows.getByText("settings.local.toml")).toBeInTheDocument();
  });
});
