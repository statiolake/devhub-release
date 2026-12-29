// @vitest-environment jsdom

/**
 * The MCP panel (`/mcp`): one row per server with how it stands and where it
 * is configured, the actions the adapter offers for the server the person is
 * on — and nothing else — each making its documented request, a request the
 * CLI refused said in the footer, and a sign-in drawn as it runs, its URLs
 * links to the default browser and a line typed under it sent to its prompt.
 */

import { aMcpSignIn } from "../../model/conversation.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import {
  NO_MCP,
  type McpServer,
  type McpSignIn,
  type McpState,
} from "../../model/conversation";
import { McpPanel, type McpPanelActions } from "./McpPanel";
import { Refusal } from "../../model/refusal";

beforeAll(() => {
  // jsdom lays nothing out: the highlighted option is kept in sight as in
  // the window.
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

function actions(): McpPanelActions & {
  readonly [K in keyof McpPanelActions]: Mock;
} {
  return {
    refresh: vi.fn(() => Promise.resolve()),
    act: vi.fn(() => Promise.resolve()),
    signIn: vi.fn(() => Promise.resolve()),
    signInInput: vi.fn(() => Promise.resolve()),
    cancelSignIn: vi.fn(() => Promise.resolve()),
    dismissSignIn: vi.fn(() => Promise.resolve()),
    openLink: vi.fn(() => Promise.resolve()),
    reportFailure: vi.fn(),
  };
}

function server(
  name: string,
  status: McpServer["status"],
  actions: McpServer["actions"],
  more: Partial<McpServer> = {},
): McpServer {
  return {
    name,
    status,
    said: status,
    error: undefined,
    source: undefined,
    actions,
    ...more,
  };
}

const SERVERS: readonly McpServer[] = [
  server("docs", "connected", ["reconnect", "disable"], {
    source: "自分の設定",
  }),
  server("linear", "needs-sign-in", ["sign-in", "reconnect", "disable"], {
    said: "needs-auth",
    source: "claude.ai のコネクタ",
  }),
  server("db", "failed", ["reconnect", "disable"], {
    error: "HTTP 503",
    source: "このプロジェクト",
  }),
  server("slow", "connecting", ["disable"], { said: "pending" }),
  server("off", "disabled", ["enable"]),
  server("odd", "unknown", ["reconnect"], { said: "sleeping" }),
];

function draw(
  mcp: McpState,
  calls = actions(),
  signIn: McpSignIn | undefined = undefined,
) {
  const onClose = vi.fn();
  const view = render(
    <McpPanel
      label="Helper"
      mcp={mcp}
      signIn={signIn}
      actions={calls}
      onClose={onClose}
    />,
  );
  return { calls, onClose, view };
}

const rows = () => screen.getAllByRole("option");
const buttons = () =>
  [...document.querySelectorAll(".mcp-detail-actions button")].map(
    (button) => button.textContent,
  );

describe("the MCP panel", () => {
  it("asks the CLI how its servers stand as it opens, and waits for the list until it has said", () => {
    const { calls } = draw(NO_MCP);
    expect(calls.refresh).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent(
      "MCP サーバーの一覧を読み込み中…",
    );
  });

  it("says in the list's place why there is none, and asks again from there", async () => {
    draw({ ...NO_MCP, failure: "MCP サーバーの一覧に失敗しました: timed out" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("timed out");
    cleanup();

    const refresh = vi.fn(() => Promise.reject(new Refusal("no CLI runs")));
    const calls = { ...actions(), refresh };
    draw(NO_MCP, calls);
    expect(await screen.findByRole("alert")).toHaveTextContent("no CLI runs");
    expect(calls.reportFailure).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("follows a server the CLI is connecting to, further and further apart, and after two minutes says so and leaves asking to the person", async () => {
    vi.useFakeTimers();
    try {
      const { calls } = draw({ ...NO_MCP, servers: SERVERS });
      fireEvent.click(rows()[3]!);
      const detail = () =>
        document.querySelector(".mcp-detail dd")!.textContent;
      const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      expect(calls.refresh).toHaveBeenCalledTimes(1);
      await after(2_000);
      expect(calls.refresh).toHaveBeenCalledTimes(2);
      await after(2_000);
      expect(calls.refresh).toHaveBeenCalledTimes(2);
      await after(2_000);
      expect(calls.refresh).toHaveBeenCalledTimes(3);
      expect(detail()).toBe("slow に接続中…");
      for (const next of [8_000, 16_000, 30_000, 30_000, 30_000])
        await after(next);
      expect(calls.refresh).toHaveBeenCalledTimes(8);
      expect(detail()).toContain("最後に確認したときは接続中");
      await after(600_000);
      expect(calls.refresh).toHaveBeenCalledTimes(8);
      fireEvent.click(screen.getByRole("button", { name: "もう一度確認" }));
      expect(calls.refresh).toHaveBeenCalledTimes(9);
      expect(detail()).toBe("slow に接続中…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks once, as it opens, when no server is being connected to", async () => {
    vi.useFakeTimers();
    try {
      const { calls } = draw({
        ...NO_MCP,
        servers: SERVERS.filter((each) => each.status !== "connecting"),
      });
      await act(() => vi.advanceTimersByTimeAsync(600_000));
      expect(calls.refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when there are none", () => {
    draw({ ...NO_MCP, servers: [] });
    expect(screen.getByRole("status")).toHaveTextContent(
      "このエージェントには MCP サーバーが設定されていません。",
    );
  });

  it("lists every server with how it stands and where it is configured", () => {
    draw({ ...NO_MCP, servers: SERVERS });
    expect(rows().map((row) => row.textContent)).toEqual([
      "docs接続済み · 自分の設定",
      "linearサインインが必要 · claude.ai のコネクタ",
      "db失敗 · このプロジェクト",
      "slow接続中…",
      "off無効",
      "odd不明（sleeping）",
    ]);
  });

  it("offers for the server the person is on exactly the actions the adapter offers, and says why a failed one failed", () => {
    draw({ ...NO_MCP, servers: SERVERS });
    expect(buttons()).toEqual(["再接続", "無効にする"]);
    fireEvent.click(rows()[1]!);
    expect(buttons()).toEqual(["サインイン…", "再接続", "無効にする"]);
    fireEvent.click(rows()[2]!);
    expect(screen.getByText("HTTP 503")).toBeInTheDocument();
    fireEvent.click(rows()[3]!);
    expect(buttons()).toEqual(["無効にする"]);
    expect(screen.getByRole("status")).toHaveTextContent("slow に接続中…");
    fireEvent.click(rows()[4]!);
    expect(buttons()).toEqual(["有効にする"]);
  });

  it("makes the request each action is, and signs in through the sign-in", () => {
    const { calls } = draw({ ...NO_MCP, servers: SERVERS });
    fireEvent.click(screen.getByRole("button", { name: "再接続" }));
    expect(calls.act).toHaveBeenCalledWith("reconnect", "docs");
    fireEvent.click(screen.getByRole("button", { name: "無効にする" }));
    expect(calls.act).toHaveBeenCalledWith("disable", "docs");
    fireEvent.click(rows()[4]!);
    fireEvent.click(screen.getByRole("button", { name: "有効にする" }));
    expect(calls.act).toHaveBeenCalledWith("enable", "off");
    fireEvent.click(rows()[1]!);
    fireEvent.click(screen.getByRole("button", { name: "サインイン…" }));
    expect(calls.signIn).toHaveBeenCalledWith("linear");
  });

  it("moves between servers with the arrows and closes on Escape", () => {
    const { onClose } = draw({ ...NO_MCP, servers: SERVERS });
    const sheet = screen.getByRole("dialog");
    fireEvent.keyDown(sheet, { key: "ArrowDown" });
    expect(rows()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("holds a server's actions while a request about it is being answered", () => {
    draw({
      ...NO_MCP,
      servers: SERVERS,
      working: [{ server: "docs", action: "reconnect" }],
    });
    expect(screen.getByText("接続済み — 処理中…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再接続" })).toBeDisabled();
  });

  it("says a request the CLI refused, and plugins that did not load, in its footer", () => {
    draw({
      ...NO_MCP,
      servers: SERVERS,
      failure: "Reconnecting db failed: Server not found: db",
      pluginErrors: [{ plugin: "broken", message: "needs x@2" }],
    });
    expect(
      screen.getByText("Reconnecting db failed: Server not found: db"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("プラグイン broken を読み込めませんでした: needs x@2"),
    ).toBeInTheDocument();
  });

  it("hands a call that could not be made to the page's root", async () => {
    const calls = actions();
    const refused = new Error("the conversation has stopped");
    calls.act.mockImplementation(() => Promise.reject(refused));
    draw({ ...NO_MCP, servers: SERVERS }, calls);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "再接続" }));
    });
    expect(calls.reportFailure).toHaveBeenCalledWith(refused);
  });
});

describe("a sign-in in the MCP panel", () => {
  const URL =
    "https://auth.example.com/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A43117%2Fcallback";
  const running: McpSignIn = aMcpSignIn({
    server: "linear",
    phase: "running",
    output: `Open this URL: ${URL}\nPaste the redirect URL: `,
    callback: { kind: "forwarded", port: 43117, to: "build-box" },
  });

  it("opens on the server being signed in to, shows what the command printed with its URL a link to the default browser, and the forward", () => {
    const { calls } = draw({ ...NO_MCP, servers: SERVERS }, actions(), running);
    expect(rows()[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("linear にサインイン中…")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: URL });
    fireEvent.click(link);
    expect(calls.openLink).toHaveBeenCalledWith(URL);
    expect(
      screen.getByText(
        "サインイン中はこのマシンの localhost:43117 を build-box に転送し、ブラウザのリダイレクトが届くようにする。",
      ),
    ).toBeInTheDocument();
    // One sign-in at a time.
    expect(screen.getByRole("button", { name: "サインイン…" })).toBeDisabled();
  });

  it("sends a line typed under it to the command's prompt, and cancels it", async () => {
    const { calls } = draw({ ...NO_MCP, servers: SERVERS }, actions(), running);
    const field = screen.getByRole("textbox", {
      name: "サインインのプロンプトに入力",
    });
    fireEvent.change(field, {
      target: { value: "http://localhost:43117/callback?code=c0de" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "送信" }));
    });
    expect(calls.signInInput).toHaveBeenCalledWith(
      "http://localhost:43117/callback?code=c0de",
    );
    expect(field).toHaveValue("");
    fireEvent.click(
      screen.getByRole("button", { name: "サインインをキャンセル" }),
    );
    expect(calls.cancelSignIn).toHaveBeenCalledOnce();
  });

  it("says why it failed, and why the callback could not be forwarded, and can be put away", () => {
    const { calls } = draw({ ...NO_MCP, servers: SERVERS }, actions(), {
      ...running,
      phase: "failed",
      callback: {
        kind: "unforwarded",
        port: 43117,
        reason: "bind: Address already in use",
      },
      failure: "`claude mcp login linear` ended with exit code 1.",
    });
    expect(screen.getByText("linear へのサインインに失敗")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "`claude mcp login linear` ended with exit code 1.",
    );
    expect(
      screen.getByText(
        /localhost:43117 を転送できませんでした: bind: Address already in use/u,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "了解" }));
    expect(calls.dismissSignIn).toHaveBeenCalledOnce();
  });
});
