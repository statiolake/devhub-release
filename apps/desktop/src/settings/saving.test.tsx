// @vitest-environment jsdom

/**
 * When a change in Settings is saved: as it is made, and one at a time, in
 * the order they were made: a transport that answers when told to is what
 * these are about.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SettingsSnapshotWire, SettingsAnswer } from "../ipc/settings";
import { type SettingsChange, setTo } from "../model/settingsChange";
import type { Config } from "../model/config";
import type { ConfigDiagnostic } from "../model/configError";
import { SettingsApp } from "./SettingsApp";
import {
  changedBy,
  testClient,
  testConfig,
  testSnapshot,
  toldSettings,
} from "./settings.testKit";

afterEach(cleanup);

const TIMEOUT = { code: "invalid_timeout", path: ["a", "timeout_ms"] } as const;

/** Settings over a file whose every change waits to be answered by the test. */
async function open(waiting?: SettingsSnapshotWire["pending"]) {
  let pending = waiting;
  let config: Config = testConfig();
  const told = toldSettings(() => ({
    ...testSnapshot(config),
    ...(pending === undefined ? {} : { pending }),
  }));
  const writes: {
    readonly change: SettingsChange;
    /** It is done, and the window is told so. */
    readonly answer: () => Promise<void>;
    readonly refuse: (why: ConfigDiagnostic) => Promise<void>;
  }[] = [];
  const write = (change: SettingsChange) =>
    new Promise<SettingsAnswer>((resolve) => {
      writes.push({
        change,
        answer: () =>
          act(async () => {
            config = changedBy(config, change);
            resolve(told.answer());
          }),
        refuse: (why) =>
          act(async () => {
            resolve(told.answer(why));
          }),
      });
    });
  let closings = 0;
  let stays = 0;
  render(
    <SettingsApp
      client={{
        ...testClient(config).client,
        close: () => {
          closings += 1;
          return Promise.resolve();
        },
        stays: () => {
          stays += 1;
          return Promise.resolve();
        },
        onSnapshot: told.onSnapshot,
        change: write,
      }}
    />,
  );
  const login = await screen.findByRole("switch", { name: /ログインシェル/u });
  const sound = screen.getByRole("switch", { name: "サウンドを鳴らす" });
  return {
    writes,
    login,
    sound,
    now: () => config,
    closed: () => closings,
    stayed: () => stays,
    /** The file was changed outside DevHub (`next`), or that was applied (none). */
    outside: (
      next: SettingsSnapshotWire["pending"],
      general: Partial<Config["general"]> = {},
    ) =>
      act(async () => {
        pending = next;
        if (next === undefined) {
          config = { ...config, general: { ...config.general, ...general } };
        }
        told.tell();
      }),
  };
}

/** What a click on `control` asks of the file before anything else happens. */
async function click(control: HTMLElement) {
  await act(async () => {
    fireEvent.click(control);
  });
}

describe("a change in Settings", () => {
  it("is saved as it is made, with no delay", async () => {
    const { writes, login, now } = await open();
    const before = now().general.import_login_environment;
    await click(login);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.change).toEqual({
      kind: "edit",
      edits: [setTo(["general", "import_login_environment"], !before)],
    });
  });

  it("waits for the one before it to be answered", async () => {
    const { writes, login, sound, now } = await open();
    const before = now().general;
    await click(login);
    await click(sound);
    // One write at a time: the second is not asked for yet, and is on screen.
    expect(writes).toHaveLength(1);
    expect(sound).toHaveProperty("checked", !before.notify_sound);

    await writes[0]!.answer();
    expect(writes).toHaveLength(2);
    // The answer to the first took nothing back of the second.
    expect(sound).toHaveProperty("checked", !before.notify_sound);

    await writes[1]!.answer();
    expect(now().general).toMatchObject({
      import_login_environment: !before.import_login_environment,
      notify_sound: !before.notify_sound,
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("made again and again while one is saved is saved as it was left", async () => {
    const { writes, login, sound, now } = await open();
    const before = now().general.notify_sound;
    await click(login);
    await click(sound);
    await click(sound);
    await click(sound);
    for (const at of [0, 1, 2, 3]) await writes[at]!.answer();
    expect(writes).toHaveLength(4);
    expect(now().general.notify_sound).toBe(!before);
  });

  it("that puts back the one being saved is saved too", async () => {
    const { writes, login, now } = await open();
    const before = now().general.import_login_environment;
    await click(login);
    await click(login);
    await writes[0]!.answer();
    await writes[1]!.answer();
    expect(now().general.import_login_environment).toBe(before);
    expect(login).toHaveProperty("checked", before);
  });

  it("keeps the window until it is saved, and closes it then", async () => {
    const { writes, login, sound, closed } = await open();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return !event.defaultPrevented;
    };
    await click(login);
    await click(sound);
    expect(leave()).toBe(false);
    await writes[0]!.answer();
    expect(closed()).toBe(0);
    await writes[1]!.answer();
    expect(closed()).toBe(1);
    expect(leave()).toBe(true);
  });

  it("keeps the window when it is refused while that closes, and says why", async () => {
    const { writes, login, closed } = await open();
    await click(login);
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    await writes[0]!.refuse(TIMEOUT);
    expect(closed()).toBe(0);
    expect(screen.getByRole("alert")).toHaveTextContent("保存されませんでした");
  });

  it("is saved without the one before it, when that one was refused", async () => {
    const { writes, login, sound, now } = await open();
    const before = now().general;
    await click(login);
    await click(sound);
    await writes[0]!.refuse(TIMEOUT);
    // The refused one is put back and said; the other is on its way alone.
    expect(login).toHaveProperty("checked", before.import_login_environment);
    expect(sound).toHaveProperty("checked", !before.notify_sound);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await writes[1]!.answer();
    expect(now().general).toEqual({
      ...before,
      notify_sound: !before.notify_sound,
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("is saved after a refused one, and says nothing of it", async () => {
    const { writes, login, sound, now } = await open();
    const before = now().general;
    await click(login);
    await writes[0]!.refuse(TIMEOUT);
    await click(sound);
    // Not before the answer: what is under the pointer does not move.
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await writes[1]!.answer();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(now().general).toEqual({
      ...before,
      notify_sound: !before.notify_sound,
    });
  });

  it("that is refused is put back, and says why in its row and the notice", async () => {
    const { writes, login, sound, now } = await open();
    const before = now().general.import_login_environment;
    await click(login);
    await writes[0]!.refuse(TIMEOUT);
    const said = "a.timeout_ms: タイムアウトは 100 から 30000 ミリ秒の間です。";
    expect(screen.getByRole("alert")).toHaveTextContent(said);
    // DevHub's name for it is in what is copied, not on the screen.
    expect(document.body).not.toHaveTextContent("invalid_timeout");
    expect(login).toHaveProperty("checked", before);
    expect(login.closest(".sf-row")).toHaveTextContent(
      "その変更は保存されませんでした。タイムアウトは 100 から 30000 ミリ秒の間です。",
    );
    expect(sound.closest(".sf-row")).not.toHaveTextContent(
      "保存されませんでした",
    );
  });
});

describe("a change made while one made outside DevHub waits", () => {
  const OUTSIDE = {
    revision: "outside",
    lines: ["orchestrator.max_running: 5 → 7"],
  };
  const HELD = "この変更も保存します。";

  it("is kept with its reason, unsaved, and saved once that one is applied", async () => {
    const { writes, login, sound, now, outside } = await open(OUTSIDE);
    const before = now().general;
    await click(login);
    await click(sound);
    expect(writes).toHaveLength(0);
    expect(login).toHaveProperty("checked", !before.import_login_environment);
    for (const control of [login, sound])
      expect(control.closest(".sf-row")).toHaveTextContent(HELD);
    expect(screen.getAllByRole("button", { name: "再読み込み" })).toHaveLength(
      1,
    );
    // Applied: what it changed is not brought back by the save.
    await outside(undefined, { notice_seconds: 77 });
    expect(writes).toHaveLength(1);
    await writes[0]!.answer();
    await writes[1]!.answer();
    expect(now().general).toEqual({
      ...before,
      notice_seconds: 77,
      import_login_environment: !before.import_login_environment,
      notify_sound: !before.notify_sound,
    });
    expect(login.closest(".sf-row")).not.toHaveTextContent(HELD);
  });

  it("is kept too when it was on its way before the window heard of that one", async () => {
    const { writes, login, sound, now, outside } = await open();
    const before = now().general;
    await click(login);
    await click(sound);
    await outside(OUTSIDE);
    await writes[0]!.refuse({ code: "conflict" });
    expect(writes).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(login).toHaveProperty("checked", !before.import_login_environment);
    await outside(undefined);
    await writes[1]!.answer();
    await writes[2]!.answer();
    expect(now().general).toEqual({
      ...before,
      import_login_environment: !before.import_login_environment,
      notify_sound: !before.notify_sound,
    });
  });

  it("is given up when the person takes it back", async () => {
    const { writes, login, now, outside } = await open(OUTSIDE);
    await click(login);
    await click(screen.getByRole("button", { name: "変更を取り消す" }));
    expect(login).toHaveProperty(
      "checked",
      now().general.import_login_environment,
    );
    await outside(undefined);
    expect(writes).toHaveLength(0);
  });

  it("is asked about when the window closes, and dropped only then", async () => {
    const { login, closed, stayed } = await open(OUTSIDE);
    await click(login);
    await act(async () => {
      window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    });
    expect(closed()).toBe(0);
    // Main is told, which ends the window when DevHub quits.
    expect(stayed()).toBe(1);
    await click(screen.getByRole("button", { name: "捨てて閉じる" }));
    expect(closed()).toBe(1);
  });
});

describe("resetting a screen", () => {
  it("waits for the change before it", async () => {
    const { writes, login } = await open();
    await click(login);
    await click(screen.getByRole("button", { name: /をデフォルトに戻す$/u }));
    await click(screen.getByRole("button", { name: "デフォルトに戻す" }));
    expect(writes).toHaveLength(1);
    await writes[0]!.answer();
    expect(writes).toHaveLength(2);
    expect(writes[1]!.change).toMatchObject({ kind: "reset" });
    await writes[1]!.answer();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a change made while it is under way, and brings back nothing it reset", async () => {
    const { writes, login, sound, now } = await open();
    const shipped = testConfig().general;
    await click(login);
    await writes[0]!.answer();
    await click(screen.getByRole("button", { name: /をデフォルトに戻す$/u }));
    await click(screen.getByRole("button", { name: "デフォルトに戻す" }));
    await click(sound);
    await writes[1]!.answer();
    expect(sound).toHaveProperty("checked", !shipped.notify_sound);
    await writes[2]!.answer();
    expect(now().general).toEqual({
      ...shipped,
      notify_sound: !shipped.notify_sound,
    });
  });
});
