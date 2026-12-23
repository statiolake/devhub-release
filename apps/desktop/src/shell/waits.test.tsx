// @vitest-environment jsdom

/**
 * The one wait (`docs/design-language.md`, "The wait"), on every surface
 * that waits for what it shows: with a backend that never answers, the
 * screen says what it waits for, and never looks like a result (nothing
 * there, a count of 0, the row before).
 *
 * The Editor's own surfaces are held to the same in `editor/page/waits.test.tsx`.
 */

import { THIS_MACHINE } from "../model/machineId";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../ipc/appShell";
import type { ShellBridge } from "../ipc/contract";
import type { TaskManagerApi } from "../ipc/taskManager";
import type { TokenManagerApi } from "../ipc/tokenManager";
import type { AppErrorWire } from "../ipc/failure";
import type { SecretsSettingsApi } from "../ipc/secrets";
import type { TrustSettingsApi } from "../ipc/trust";
import type { VoiceSetupApi } from "../ipc/voice";
import type { WebSignInApi } from "../ipc/web";
import type { SettingsClient } from "../settings/client";
import { PhoneGroup } from "../settings/PhoneGroup";
import { SettingsApp } from "../settings/SettingsApp";
import { testConfig } from "../settings/settings.testKit";
import {
  ThemePreviewRow,
  type ThemesClient,
} from "../settings/ThemePreviewRow";
import { SecretsSection } from "../settings/SecretsSection";
import { TrustSection } from "../settings/TrustSection";
import { VoiceGroup } from "../settings/VoiceGroup";
import { TaskManagerApp } from "../taskManager/TaskManagerApp";
import { TokenManagerApp } from "../tokenManager/TokenManagerApp";
import { PhoneUiStore } from "../web/phoneUi";
import { createRouter } from "../web/router";
import { FailureStore, WebApp } from "../web/WebApp";
import { Picker, type PickerItem } from "./components/shell/Picker";
import {
  SessionPreview,
  useSessionPreview,
  type PreviewTarget,
} from "./components/shell/sessionRows";
import { Waiting } from "./components/shell/SurfaceState";
import { seedModel } from "./model/model.fixture";
import { waitAfterMs } from "./motion";
import { GroupPage } from "./pageHost/GroupPage";
import { isTestSupport } from "../model/testSupport.testKit";
import { NO_MCP, type ConversationEvent } from "../model/conversation";
import { McpPanel, type McpPanelActions } from "./conversation/McpPanel";
import {
  draw,
  fakeActions,
  installResizeObserver,
} from "./conversation/surface.testKit";
import {
  entryEvent,
  foldedTranscript,
  user,
} from "./conversation/transcripts.fixture";
import { errorWire } from "../model/failure";
import { Refusal } from "../model/refusal";

const never = <T,>(): Promise<T> => new Promise<T>(() => undefined);

/** A backend that never answers: every request pends, every listener is taken. */
function silent<T extends object>(given: Partial<T> = {}): T {
  return new Proxy(given as T, {
    get: (target, name) =>
      name in target
        ? target[name as keyof T]
        : /^(?:on[A-Z]|subscribe)/u.test(String(name))
          ? () => () => undefined
          : () => never(),
  });
}

/** What the waits on screen say. */
const said = () =>
  [...document.querySelectorAll(".mac-wait")].map((one) => {
    expect(one).toHaveAttribute("role", "status");
    return one.textContent;
  });

beforeEach(() => {
  installResizeObserver();
  // jsdom lays nothing out, so it has none.
  Element.prototype.scrollIntoView = () => undefined;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a surface whose backend never answers", () => {
  it.each([
    [
      "the Settings window",
      <SettingsApp key="s" client={silent<SettingsClient>()} />,
      "設定を読み込み中…",
      undefined,
    ],
    [
      "Settings' trust decisions",
      <TrustSection key="t" trust={silent<TrustSettingsApi>()} />,
      "信頼の決定を読み込み中…",
      "まだ何も信頼していません",
    ],
    [
      "Settings' phone",
      <PhoneGroup
        key="p"
        client={silent<WebSignInApi>()}
        config={testConfig()}
        change={() => undefined}
      />,
      "スマートフォン用ページの状態を読み込み中…",
      undefined,
    ],
    [
      "Settings' voice input",
      <VoiceGroup
        key="v"
        client={silent<VoiceSetupApi>()}
        change={() => undefined}
      />,
      "音声入力の状態を読み込み中…",
      undefined,
    ],
    [
      "Settings' themes",
      <ThemePreviewRow key="h" client={silent<ThemesClient>()} />,
      "テーマの一覧を読み込み中…",
      /0 個のテーマ/u,
    ],
    [
      "the Task Manager",
      <TaskManagerApp key="m" client={silent<TaskManagerApi>()} />,
      "プロセスを読み込み中…",
      undefined,
    ],
    [
      "the token report",
      <TokenManagerApp key="r" client={silent<TokenManagerApi>()} />,
      "トランスクリプトを読み込み中…",
      undefined,
    ],
    [
      "a group's page",
      <GroupPage
        key="g"
        group={undefined}
        act={() => undefined}
        field={{
          written: { text: "", caret: 0 },
          write: () => undefined,
          send: () => undefined,
          flush: () => undefined,
        }}
      />,
      "グループを読み込み中…",
      undefined,
    ],
  ])("%s says what it waits for", (_name, surface, words, result) => {
    render(surface);
    expect(said()).toEqual([words]);
    if (result !== undefined) expect(screen.queryByText(result)).toBeNull();
  });

  it("the folders of a machine say which folder is read, and never that there are none", async () => {
    render(
      <TrustSection
        trust={silent<TrustSettingsApi>({
          onGrants: (listener) => {
            queueMicrotask(() => {
              listener([]);
            });
            return () => undefined;
          },
          machines: () =>
            Promise.resolve([{ id: THIS_MACHINE, label: "このマシン" }]),
        })}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(
      screen.getAllByRole("button", { name: "フォルダ以下をすべて信頼…" })[0]!,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(said()).toEqual(["ホームフォルダ の中を読み込み中…"]);
    expect(screen.queryByText("中にフォルダはない。")).toBeNull();
  });
});

describe("what could not be read", () => {
  /** The first reading fails, the next never answers. */
  function failsOnce<T>(): () => Promise<T> {
    let asked = 0;
    return () =>
      asked++ === 0 ? Promise.reject(new Refusal("応答なし")) : never<T>();
  }
  /** A state main could not read, as it says so. */
  function unread<E extends object>(
    listener: (read: { readonly unread: AppErrorWire } & E) => void,
    beside = {} as E,
  ) {
    queueMicrotask(() => {
      listener({ ...beside, unread: errorWire(new Refusal("応答なし")) });
    });
    return () => undefined;
  }
  const passes = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

  it.each([
    [
      "the Settings window",
      () => (
        <SettingsApp
          client={silent<SettingsClient>({
            onSnapshot: (listener) => unread(listener, { revision: 1 }),
          })}
        />
      ),
      "設定を読み込めませんでした",
      "設定を読み込み中…",
    ],
    [
      "Settings' themes",
      () => (
        <ThemePreviewRow
          client={silent<ThemesClient>({ themes: failsOnce() })}
        />
      ),
      /テーマの一覧を読み込めませんでした/u,
      "テーマの一覧を読み込み中…",
    ],
    [
      "Settings' secrets",
      () => (
        <SecretsSection
          secrets={silent<SecretsSettingsApi>({ onSecrets: unread })}
        />
      ),
      "シークレットの一覧を読み込めませんでした",
      "シークレットの一覧を読み込み中…",
    ],
  ])(
    "%s says so in its place, and is waited for again from there",
    async (_name, surface, failed, words) => {
      render(surface());
      await passes();
      expect(said()).toEqual([]);
      expect(screen.getByText(failed)).toBeInTheDocument();
      expect(screen.getByText(/応答なし/u)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "再試行" }));
      expect(screen.queryByText(failed)).toBeNull();
      expect(said()).toEqual([words]);
    },
  );

  it("the processes are read again by the button, and by the next reading", async () => {
    const snapshot = vi.fn(() => Promise.reject(new Refusal("応答なし")));
    render(<TaskManagerApp client={silent<TaskManagerApi>({ snapshot })} />);
    await passes();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "プロセスを読み込めませんでした応答なし",
    );
    const asked = snapshot.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(snapshot.mock.calls.length).toBe(asked + 1);
    await passes();
  });

  it("a folder of another machine is listed again from where it says so", async () => {
    const browse = vi.fn(() => Promise.reject(new Refusal("応答なし")));
    render(
      <TrustSection
        trust={silent<TrustSettingsApi>({
          onGrants: (listener) => {
            queueMicrotask(() => {
              listener([]);
            });
            return () => undefined;
          },
          machines: () =>
            Promise.resolve([{ id: THIS_MACHINE, label: "このマシン" }]),
          browse,
        })}
      />,
    );
    await passes();
    fireEvent.click(
      screen.getAllByRole("button", { name: "フォルダ以下をすべて信頼…" })[0]!,
    );
    await passes();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "ホームフォルダ の中を読み込めませんでした: 応答なし",
    );
    const asked = browse.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(browse.mock.calls.length).toBe(asked + 1);
    expect(said()).toEqual(["ホームフォルダ の中を読み込み中…"]);
    await passes();
  });
});

describe("the phone's page, while DevHub never answers", () => {
  const phoneUi = () => new PhoneUiStore();
  function phone(address: string, snapshot?: AppSnapshotWire) {
    window.history.replaceState(null, "", address);
    window.devhub = silent<ShellBridge>();
    if (snapshot !== undefined) seedModel({ snapshot });
    const subscribe = () => () => undefined;
    const press = () => undefined;
    const current = { kind: "current" } as const;
    render(
      <WebApp
        router={createRouter(window)}
        failures={new FailureStore()}
        phoneUi={phoneUi()}
        touch={{
          link: { state: () => current, subscribe, connect: press },
          calls: {
            waiting: () => undefined,
            subscribe,
            retry: press,
            giveUp: press,
          },
          reload: press,
        }}
        signOut={press}
      />,
    );
  }

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    delete window.devhub;
  });

  it("says that it is connecting, and not that nothing is there", () => {
    phone("/agent/A1");
    expect(said()).toEqual(["DevHub に接続中…"]);
    expect(screen.queryByText(/エージェント A1 がいません/u)).toBeNull();
  });

  it("names the board under the pane's bar", () => {
    phone("/orchestrator", {
      revision: 1,
      readiness: "ready",
      selection: { context: { kind: "orchestrator" } },
      workspaces: [],
    } as unknown as AppSnapshotWire);
    expect(said()).toEqual(["Orchestrator のボードを読み込み中…"]);
    expect(
      screen.getByRole("heading", { name: "Orchestrator" }),
    ).toBeInTheDocument();
  });
});

describe("a conversation", () => {
  const READING = "会話を読み込み中…";
  const quiet = () => act(async () => void (await Promise.resolve()));

  it("whose past is still being read says so in its middle, then at the end of what is there", async () => {
    const reading: ConversationEvent = { type: "restoring", restoring: true };
    const view = draw(foldedTranscript([reading]));
    await quiet();
    expect(said()).toEqual([READING]);
    expect(screen.queryByText("エージェントに何をさせますか？")).toBeNull();
    view.redraw(foldedTranscript([reading, entryEvent(user("u1", "hi"))]));
    expect(said()).toEqual([READING]);
    view.redraw(foldedTranscript([entryEvent(user("u1", "hi"))]));
    expect(said()).toEqual([]);
  });

  it("names the profiles it does not know yet, and why when they could not be read", async () => {
    let refuse: (why: Error) => void = () => undefined;
    const asked = new Promise<never>((_, reject) => {
      refuse = reject;
    });
    draw(foldedTranscript([]), fakeActions({ profileChoices: () => asked }));
    await quiet();
    expect(said()).toEqual(["プロファイルを読み込み中…"]);
    refuse(new Refusal("the link is down"));
    await quiet();
    expect(said()).toEqual([]);
    expect(
      screen.getByText(/プロファイルを読み込めませんでした: the link is down/u),
    ).toBeInTheDocument();
  });

  it("names the MCP list its CLI has not given, and not that there are no servers", async () => {
    render(
      <McpPanel
        label="Agent 1"
        mcp={NO_MCP}
        signIn={undefined}
        actions={silent<McpPanelActions>()}
        onClose={() => undefined}
      />,
    );
    await quiet();
    expect(said()).toEqual(["MCP サーバーの一覧を読み込み中…"]);
    expect(screen.queryByText(/MCP サーバーが設定されていません/u)).toBeNull();
  });
});

describe("a picker whose source is still answering", () => {
  function Sheet({
    items,
    waiting,
  }: {
    readonly items: readonly PickerItem[];
    readonly waiting: string | undefined;
  }) {
    return (
      <Picker
        preview="none"
        title="ファイルを開く"
        question={undefined}
        items={items}
        waiting={waiting}
        emptyNoItems="ファイルがありません"
        emptyNoMatch="一致するファイルがありません"
        onChoose={() => undefined}
        onCancel={() => undefined}
      />
    );
  }
  const READING = "ファイルの一覧を読み込み中…";
  const count = () => document.querySelector(".picker-count")?.textContent;
  const ONE: readonly PickerItem[] = [{ id: "a", label: "a.ts" }];

  it("says it in the rows' place while there are none: no count of 0, not that there is none", () => {
    const view = render(<Sheet items={[]} waiting={READING} />);
    expect(said()).toEqual([READING]);
    expect(count()).toBe("");
    expect(screen.queryByText("ファイルがありません")).toBeNull();
    view.rerender(<Sheet items={[]} waiting={undefined} />);
    expect(said()).toEqual([]);
    expect(count()).toBe("0 件");
    expect(screen.getByText("ファイルがありません")).toBeInTheDocument();
  });

  it("says it beside the count once there are, and no miss is one before the last answer", () => {
    const view = render(<Sheet items={ONE} waiting={READING} />);
    expect(said()).toEqual([READING]);
    expect(count()).toBe("1 件");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "zz" } });
    expect(said()).toEqual([READING]);
    expect(screen.queryByText("一致するファイルがありません")).toBeNull();
    view.rerender(<Sheet items={ONE} waiting={undefined} />);
    expect(
      screen.getByText("一致するファイルがありません"),
    ).toBeInTheDocument();
  });
});

describe("one wait drawn in another place", () => {
  it("goes on from when it began: a picker's, as its first rows come", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    function Sheet({ items }: { readonly items: readonly PickerItem[] }) {
      return (
        <Picker
          preview="none"
          title="ファイルを開く"
          question={undefined}
          items={items}
          waiting="ファイルの一覧を読み込み中…"
          onChoose={() => undefined}
          onCancel={() => undefined}
        />
      );
    }
    const lasted = () =>
      document
        .querySelector<HTMLElement>(".mac-wait")
        ?.style.getPropertyValue("--wait-lasted");
    const view = render(<Sheet items={[]} />);
    expect(lasted()).toBe("0ms");
    now.mockReturnValue(1_250);
    view.rerender(<Sheet items={[{ id: "a", label: "a.ts" }]} />);
    expect(document.querySelector(".picker-search .mac-wait")).not.toBeNull();
    expect(lasted()).toBe("250ms");
    now.mockRestore();
  });
});

describe("a session picker's preview", () => {
  const target = (key: string, read: PreviewTarget["read"]): PreviewTarget => ({
    key,
    cli: "Claude",
    cwd: "/home/user/app",
    read,
  });
  function Beside({ on }: { readonly on: PreviewTarget }) {
    return <SessionPreview preview={useSessionPreview(on)} empty={false} />;
  }

  it("is the row's own or the wait, never the row before", async () => {
    const a = target("a", () =>
      Promise.resolve([{ role: "person", text: "the words of a" }]),
    );
    const view = render(<Beside on={a} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.getByText("the words of a")).toBeInTheDocument();
    expect(said()).toEqual([]);

    view.rerender(<Beside on={target("b", () => never())} />);
    expect(screen.queryByText("the words of a")).toBeNull();
    expect(said()).toEqual(["セッションの終わりを読み込み中…"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(said()).toEqual(["セッションの終わりを読み込み中…"]);
  });
});

describe("a session picker's preview that could not be read", () => {
  it("says why there, and reads it again from there", async () => {
    let fails = true;
    const on: PreviewTarget = {
      key: "a",
      cli: "Claude",
      cwd: "/home/user/app",
      read: () =>
        fails
          ? Promise.reject(new Error("接続が切れました"))
          : Promise.resolve([{ role: "person", text: "the words of a" }]),
    };
    function Beside() {
      return <SessionPreview preview={useSessionPreview(on)} empty={false} />;
    }
    render(<Beside />);
    const passes = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    await passes();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "セッションの終わりを読み込めません",
    );
    fails = false;
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    await passes();
    expect(screen.getByText("the words of a")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the wait's threshold", () => {
  const SRC = join(__dirname, "..");
  const sheet = readFileSync(join(__dirname, "styles/wait.css"), "utf8");

  it("is one token, read by the component's sheet and by script", () => {
    expect(sheet).toMatch(
      /\.mac-wait \{[^}]*\bboth;\s*animation-delay: calc\(var\(--wait-after\) - var\(--wait-lasted, 0ms\)\);/u,
    );
    document.documentElement.style.setProperty("--wait-after", "320ms");
    expect(waitAfterMs()).toBe(320);
    document.documentElement.style.removeProperty("--wait-after");
  });

  it("is held by every wait but those of a document with nothing else to show", () => {
    expect(sheet).toMatch(
      /\.mac-wait\[data-at-once\] \{\s*animation: none;\s*\}/u,
    );
    render(
      <>
        <Waiting label="a" />
        <Waiting label="b" line />
        <Waiting label="c" atOnce />
      </>,
    );
    const marked = [...document.querySelectorAll(".mac-wait")].map((one) =>
      one.hasAttribute("data-at-once"),
    );
    expect(marked).toEqual([false, false, true]);
    const uses = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !isTestSupport(file))
      .filter((file) =>
        /<Waiting\b[^>]*\batOnce\b/u.test(
          readFileSync(join(SRC, file), "utf8"),
        ),
      )
      .sort();
    expect(uses).toEqual(["settings/SettingsApp.tsx", "web/SignIn.tsx"]);
  });
});
