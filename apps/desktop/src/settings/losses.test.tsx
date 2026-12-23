// @vitest-environment jsdom

/**
 * What the person changed in Settings is in the file, and nothing anybody
 * else put there is taken back: whoever wrote first, whatever is refused, and
 * however the window goes. Each row is one such meeting; only what the file
 * ends with, and what the window says, is asked.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../model/config";
import { SettingsApp } from "./SettingsApp";
import { fakeMain, testConfig } from "./settings.testKit";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

type Main = ReturnType<typeof fakeMain>;
type Source = Config["workspace_sources"][number];

const source = (id: string, path = `~/${id}`): Source => ({
  type: "date",
  id,
  path,
  create_if_missing: true,
});

const general = (config: Config, next: Partial<Config["general"]>): Config => ({
  ...config,
  general: { ...config.general, ...next },
});

const act0 = (what: () => void) =>
  act(async () => {
    what();
  });
const press = (name: RegExp | string, role = "switch") =>
  act0(() => {
    fireEvent.click(screen.getByRole(role, { name }));
  });
const type = (name: RegExp | string, text: string) =>
  act0(() => {
    fireEvent.change(screen.getByRole("textbox", { name }), {
      target: { value: text },
    });
  });
const enter = (name: RegExp | string) =>
  act0(() => {
    fireEvent.keyDown(screen.getByRole("textbox", { name }), { key: "Enter" });
  });
const show = (tab: string) => press(tab, "tab");
const PATH = "日付付きワークスペースのパス";
const setPath = async (id: string, path: string) => {
  await press(new RegExp(`^${id}\\b`, "u"), "option");
  await type(PATH, path);
  await enter(PATH);
};
/** The window is asked to close; whether it went. */
const close = async (main: Main) => {
  let stays = false;
  await act(async () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    stays = event.defaultPrevented;
  });
  await main.settle();
  return !stays || main.closed() > 0;
};

interface Row {
  readonly it: string;
  readonly sources?: readonly Source[];
  /** What is done, up to every request being answered. */
  readonly does: (main: Main) => Promise<unknown>;
  /** What the file then has. */
  readonly has: (config: Config) => unknown;
  readonly is: unknown;
  readonly says?: string;
}

const LOGIN = /ログインシェル/u;
const SOUND = "サウンドを鳴らす";
const SECONDS = /お知らせの表示時間/u;
const shipped = testConfig().general;

const ROWS: readonly Row[] = [
  {
    it: "a row changed right after DevHub itself wrote the file, before the window heard",
    does: async (main) => {
      await main.write((config) => general(config, { notice_seconds: 77 }));
      await press(SOUND);
    },
    has: ({ general: { notice_seconds, notify_sound } }) => [
      notice_seconds,
      notify_sound,
    ],
    is: [77, !shipped.notify_sound],
  },
  {
    it: "a row changed while DevHub's own write is told to the window",
    does: async (main) => {
      await press(SOUND);
      await main.write((config) => general(config, { notice_seconds: 77 }));
      await main.tell();
    },
    has: ({ general: { notice_seconds, notify_sound } }) => [
      notice_seconds,
      notify_sound,
    ],
    is: [77, !shipped.notify_sound],
  },
  {
    it: "text typed and not committed as the window closes",
    does: async (main) => {
      await type(SECONDS, "31");
      expect(await close(main)).toBe(true);
    },
    has: (config) => config.general.notice_seconds,
    is: 31,
  },
  {
    it: "a message typed and not left as the window closes",
    does: async (main) => {
      await show("アクション");
      await type("Agent Action のメッセージ", "x\n");
      expect(await close(main)).toBe(true);
    },
    has: (config) => config.agent_actions[0]?.template,
    is: "x\n",
  },
  {
    it: "text typed that is no value keeps the window, which asks",
    does: async (main) => {
      await type(SECONDS, "many");
      expect(await close(main)).toBe(false);
      await press("捨てて閉じる", "button");
      expect(await close(main)).toBe(true);
    },
    has: (config) => config.general.notice_seconds,
    is: shipped.notice_seconds,
    // The field's own word, on a page that would be gone.
    says: "0 から 3600 まで",
  },
  {
    it: "an entry being added that says only a part of what it must",
    does: async (main) => {
      await press("タイマーを追加", "button");
      const field = (key: string) => `Orchestrator のタイマー 1 の${key}`;
      await type(field("名前"), "tick");
      expect(await close(main)).toBe(false);
      await press("閉じない", "button");
      await type(field("間隔"), "5m");
      expect(await close(main)).toBe(true);
    },
    has: (config) => config.orchestrator.timers,
    is: [{ name: "tick", interval: "5m" }],
  },
  {
    it: "text typed as main shows another page of the window",
    does: async (main) => {
      await type(SECONDS, "31");
      await main.showPage("Keyboard");
    },
    has: (config) => config.general.notice_seconds,
    is: 31,
  },
  {
    it: "a held change of an entry, over one taken out and one added outside",
    sources: [source("a"), source("b"), source("c")],
    does: async (main) => {
      await show("ワークスペース");
      await main.outside((config) => ({
        ...config,
        workspace_sources: [source("b"), source("c"), source("d")],
      }));
      await setPath("b", "~/mine");
      await main.accept();
    },
    has: (config) => config.workspace_sources,
    is: [source("b", "~/mine"), source("c"), source("d")],
  },
  {
    it: "a held change of an entry, over one added outside",
    sources: [source("a"), source("b")],
    does: async (main) => {
      await show("ワークスペース");
      await main.outside((config) => ({
        ...config,
        workspace_sources: [source("n"), ...config.workspace_sources],
      }));
      await setPath("b", "~/mine");
      await main.accept();
    },
    has: (config) => config.workspace_sources,
    is: [source("n"), source("a"), source("b", "~/mine")],
  },
  {
    it: "a held change of an entry taken out outside, which is refused at its row",
    sources: [source("a"), source("b")],
    does: async (main) => {
      await show("ワークスペース");
      await main.outside((config) => ({
        ...config,
        workspace_sources: [source("a")],
      }));
      await setPath("b", "~/mine");
      await main.accept();
    },
    has: (config) => config.workspace_sources,
    is: [source("a")],
    says: "もうありません",
  },
  {
    it: "a change of one entry behind an added one that is refused",
    sources: [source("a")],
    does: async (main) => {
      main.refuses((config) => config.workspace_sources.length > 1);
      await show("ワークスペース");
      await press("ソースを追加", "button");
      await setPath("a", "~/mine");
    },
    has: (config) => config.workspace_sources,
    is: [source("a", "~/mine")],
    says: "保存されませんでした",
  },
  {
    it: "a second change of the entry whose first is refused",
    sources: [source("a")],
    does: async (main) => {
      main.refuses((config) =>
        config.workspace_sources.some(
          (one) => one.type === "date" && one.path === "~/bad",
        ),
      );
      await show("ワークスペース");
      await setPath("a", "~/bad");
      await press("存在する前から候補に出す");
    },
    has: (config) => config.workspace_sources,
    is: [{ ...source("a"), create_if_missing: false }],
    says: "保存されませんでした",
  },
  {
    it: "a held key given to a command, over one given outside",
    does: async (main) => {
      await show("キーボード");
      await main.outside((config) => ({
        ...config,
        keybindings: [BOUND, ...config.keybindings],
      }));
      const unbind = screen.getAllByRole("button", { name: "割り当て解除" });
      await act0(() => {
        fireEvent.click(unbind.find((one) => !one.hasAttribute("disabled"))!);
      });
      await main.accept();
    },
    has: ({ keybindings: [first, second] }) => [first, second?.command],
    is: [{ keys: "<D-F9>", in: ["global"], command: "settings", args: [] }, ""],
  },
  {
    it: "the second of two quick changes as the window closes",
    does: async (main) => {
      await press(LOGIN);
      await press(SOUND);
      expect(await close(main)).toBe(true);
    },
    has: ({ general: { import_login_environment, notify_sound } }) => [
      import_login_environment,
      notify_sound,
    ],
    is: [!shipped.import_login_environment, !shipped.notify_sound],
  },
  {
    it: "a change made while a reset is under way",
    does: async (main) => {
      await press(LOGIN);
      await main.settle();
      await press(/をデフォルトに戻す$/u, "button");
      await press("デフォルトに戻す", "button");
      await press(SOUND);
    },
    has: ({ general: { import_login_environment, notify_sound } }) => [
      import_login_environment,
      notify_sound,
    ],
    is: [shipped.import_login_environment, !shipped.notify_sound],
  },
  {
    it: "a change made while one made outside waits",
    does: async (main) => {
      await main.outside((config) => general(config, { notice_seconds: 77 }));
      await press(SOUND);
      expect(screen.getByRole("switch", { name: SOUND })).toHaveProperty(
        "checked",
        !shipped.notify_sound,
      );
      await main.accept();
    },
    has: ({ general: { notice_seconds, notify_sound } }) => [
      notice_seconds,
      notify_sound,
    ],
    is: [77, !shipped.notify_sound],
  },
  {
    it: "a change put back while it is being saved",
    does: async () => {
      await press(LOGIN);
      await press(LOGIN);
    },
    has: (config) => config.general.import_login_environment,
    is: shipped.import_login_environment,
  },
  {
    it: "a change on its way as DevHub quits",
    does: async (main) => {
      await press(LOGIN);
      await type(SECONDS, "31");
      expect(await close(main)).toBe(true);
      expect(main.stayed()).toBe(0);
    },
    has: ({ general: { import_login_environment, notice_seconds } }) => [
      import_login_environment,
      notice_seconds,
    ],
    is: [!shipped.import_login_environment, 31],
  },
];

const BOUND: Config["keybindings"][number] = {
  keys: "<D-F9>",
  in: ["global"],
  command: "settings",
  args: [],
};

describe("the file has what was changed, and what others wrote", () => {
  it.each(ROWS)("$it", async ({ sources = [], does, has, is, says }) => {
    const main = fakeMain(testConfig({ workspace_sources: sources }));
    render(<SettingsApp client={main.client} />);
    await screen.findByRole("switch", { name: LOGIN });
    await does(main);
    await main.settle();
    expect(has(main.file())).toEqual(is);
    if (says === undefined) expect(screen.queryByRole("alert")).toBeNull();
    else expect(screen.getByRole("alert")).toHaveTextContent(says);
  });
});
