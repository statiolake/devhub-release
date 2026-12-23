/**
 * The MCP panel of a GUI Agent: what `/mcp` opens.
 *
 * Every MCP server the Agent's CLI reports, how it stands and where it is
 * configured, and what can be done about it — the actions its adapter offers
 * (`McpServer.actions`), drawn as they are offered, so one panel serves
 * Claude and Codex alike without asking which it is drawing. The list is the
 * CLI's answer to the status request the panel makes as it opens and that
 * every action it takes makes again when it is done. Until the first answer
 * the list is waited for, and says why when it does not come. While the CLI is
 * connecting to a server the panel asks again by itself, since the CLI does
 * not say when that is over (`FOLLOW_AFTER_MS`).
 *
 * A sign-in (`Transcript.mcpSignIn`) is the CLI's own `mcp login` running on
 * the Agent's machine: what it prints is drawn as it prints it, with its
 * URLs as links to the default browser, and a line typed under it goes to
 * the command's prompt — which is where the redirect URL is pasted back when
 * the browser cannot reach the command by itself.
 *
 * It is a panel (`components/shell/Panel`) with a picker's bands — the
 * heading, the list and the aside — and not a `Picker`: it is not a question
 * with one answer, it stays up while its actions run and their outcomes come
 * back, and its aside takes typing. What fails is said where it happened: a
 * request the CLI refused in the footer (`McpState.failure`), or in the
 * list's place when it was the list that was asked for, a sign-in that
 * failed in the sign-in, and a call that could not be made at all at the
 * page's root, like every other.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { OptionList, optionKeyMove } from "../components/OptionList";
import { Panel } from "../components/shell/Panel";
import { UnreadSurface, Waiting } from "../components/shell/SurfaceState";
import { StatusMark, type Status } from "../components/StatusMark";
import { Facts } from "../components/shell/Facts";
import type {
  McpAction,
  McpServer,
  McpSignIn,
  McpState,
} from "../../model/conversation";
import { findUrls } from "../../model/urlText";
import { failureWords } from "../failure";
import { PickerProblem } from "../components/shell/PickerParts";

export interface McpPanelActions {
  /** Ask the CLI how its MCP servers stand. */
  readonly refresh: () => Promise<void>;
  readonly act: (
    action: Exclude<McpAction, "sign-in">,
    server: string,
  ) => Promise<void>;
  readonly signIn: (server: string) => Promise<void>;
  readonly signInInput: (text: string) => Promise<void>;
  readonly cancelSignIn: () => Promise<void>;
  readonly dismissSignIn: () => Promise<void>;
  readonly openLink: (url: string) => Promise<void>;
  readonly reportFailure: (error: unknown) => void;
}

export interface McpPanelProps {
  /** The Agent's name, for the sentence under the title. */
  readonly label: string;
  readonly mcp: McpState;
  readonly signIn: McpSignIn | undefined;
  readonly actions: McpPanelActions;
  readonly onClose: () => void;
}

const STATUS_WORDS: Readonly<Record<McpServer["status"], string>> = {
  connected: "接続済み",
  "needs-sign-in": "サインインが必要",
  failed: "失敗",
  connecting: "接続中…",
  disabled: "無効",
  unknown: "不明",
};

const STATUS_MARKS: Readonly<Record<McpServer["status"], Status>> = {
  connected: "idle",
  "needs-sign-in": "asking",
  failed: "failed",
  connecting: "working",
  disabled: "held",
  unknown: "unknown",
};

const ACTION_WORDS: Readonly<Record<McpAction, string>> = {
  "sign-in": "サインイン…",
  reconnect: "再接続",
  enable: "有効にする",
  disable: "無効にする",
};

/** How a server's status reads: DevHub's word, and the CLI's when DevHub has none. */
export function statusText(server: McpServer): string {
  return server.status === "unknown"
    ? `${STATUS_WORDS.unknown}（${server.said}）`
    : STATUS_WORDS[server.status];
}

/**
 * How long after the last time the CLI is asked again while it is connecting
 * to a server: two minutes in all, further and further apart, and then the
 * panel says how it stood last and leaves asking to the person. Not for ever:
 * each answer names every server and is kept in the Agent's journal, and a
 * question wakes an Agent that fell asleep.
 */
const FOLLOW_AFTER_MS = [
  2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
] as const;

export function McpPanel({
  label,
  mcp,
  signIn,
  actions,
  onClose,
}: McpPanelProps) {
  const headingId = useId();
  const questionId = useId();
  const listId = useId();
  const { refresh, reportFailure } = actions;
  const servers = mcp.servers;
  /** Why the CLI could not be asked, the last time it was. */
  const [unasked, setUnasked] = useState<string | undefined>(undefined);
  const ask = useCallback(() => {
    refresh().then(
      () => setUnasked(undefined),
      (error: unknown) => {
        setUnasked(failureWords(error));
        reportFailure(error);
      },
    );
  }, [refresh, reportFailure]);
  // Asked as it opens: what the CLI said last may be a turn old.
  useEffect(ask, [ask]);
  /** Why there is no list, while there is none. */
  const unread = servers === undefined ? (mcp.failure ?? unasked) : undefined;
  const refused = servers === undefined ? undefined : mcp.failure;

  /** The servers being connected to, and how often they were asked about since these are they. */
  const connecting = (servers ?? [])
    .filter((server) => server.status === "connecting")
    .map((server) => server.name)
    .join("\n");
  const [followed, setFollowed] = useState({ connecting, times: 0 });
  if (followed.connecting !== connecting) setFollowed({ connecting, times: 0 });
  const next =
    connecting === "" || unasked !== undefined
      ? undefined
      : FOLLOW_AFTER_MS[followed.times];
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => {
      setFollowed((before) => ({ ...before, times: before.times + 1 }));
      ask();
    }, next);
    return () => clearTimeout(timer);
  }, [next, followed, ask]);
  const followAgain = () => {
    setFollowed({ connecting, times: 0 });
    ask();
  };

  const [selected, setSelected] = useState<string | undefined>(signIn?.server);
  const at = Math.max(
    0,
    servers?.findIndex((server) => server.name === selected) ?? 0,
  );
  const current = servers?.[at];
  const choose = (index: number) => {
    setSelected(servers?.[index]?.name);
  };
  const options = useMemo(
    () =>
      (servers ?? []).map((server) => ({
        id: server.name,
        name: server.name,
        glyph: (
          <StatusMark
            status={STATUS_MARKS[server.status]}
            word={STATUS_WORDS[server.status]}
          />
        ),
        subtitle: `${statusText(server)}${server.source === undefined ? "" : ` · ${server.source}`}`,
      })),
    [servers],
  );

  return (
    <Panel
      name={{ labelledBy: headingId }}
      describedBy={questionId}
      className="has-preview mcp-panel"
      onKeyDown={(event) => {
        // Typing in the sign-in's field is typing, not moving.
        if (event.target instanceof HTMLInputElement) return;
        const to = optionKeyMove(event, at, options.length, {
          ends: true,
          list: listId,
        });
        if (to === undefined) return;
        event.preventDefault();
        choose(to);
      }}
      onClose={onClose}
    >
      <header className="picker-header">
        <div className="picker-heading">
          <h2 className="picker-title" id={headingId}>
            MCP サーバー
          </h2>
        </div>
        <p className="picker-question mac-caption" id={questionId}>
          {`${label} の MCP サーバー（CLI の報告による）。`}
        </p>
      </header>
      <div className="picker-body">
        <div className="picker-list">
          {servers === undefined ? (
            <UnreadSurface
              what="MCP サーバーの一覧"
              reading={{ failure: unread, again: ask }}
              primary
            />
          ) : servers.length === 0 ? (
            <p className="picker-empty mac-caption" role="status">
              このエージェントには MCP サーバーが設定されていません。
            </p>
          ) : (
            <OptionList
              id={listId}
              label="MCP サーバー"
              options={options}
              highlighted={at}
              onChoose={choose}
            />
          )}
        </div>
        <aside className="picker-aside">
          {current === undefined ? null : (
            <ServerDetail
              server={current}
              working={mcp.working.some((each) => each.server === current.name)}
              signIn={signIn?.server === current.name ? signIn : undefined}
              signingInElsewhere={
                signIn?.phase === "running" && signIn.server !== current.name
                  ? signIn.server
                  : undefined
              }
              askAgain={next === undefined ? followAgain : undefined}
              actions={actions}
            />
          )}
        </aside>
      </div>
      <footer className="picker-footer">
        {refused === undefined && mcp.pluginErrors.length === 0 ? null : (
          <div className="picker-note mac-caption" role="status">
            {refused === undefined ? null : (
              <PickerProblem>{refused}</PickerProblem>
            )}
            {mcp.pluginErrors.map((error) => (
              <PickerProblem key={error.plugin}>
                {`プラグイン ${error.plugin} を読み込めませんでした: ${error.message}`}
              </PickerProblem>
            ))}
          </div>
        )}
        <div className="picker-actions">
          <button type="button" className="mac-button" onClick={onClose}>
            閉じる
          </button>
        </div>
      </footer>
    </Panel>
  );
}

function ServerDetail({
  server,
  working,
  signIn,
  signingInElsewhere,
  askAgain,
  actions,
}: {
  readonly server: McpServer;
  readonly working: boolean;
  readonly signIn: McpSignIn | undefined;
  readonly signingInElsewhere: string | undefined;
  /** Follow it again while it is connected to; absent while the panel does. */
  readonly askAgain: (() => void) | undefined;
  readonly actions: McpPanelActions;
}) {
  const { reportFailure } = actions;
  const running = signIn?.phase === "running";
  const connecting = server.status === "connecting";
  return (
    <div className="mcp-detail">
      <h3 className="mcp-detail-name">{server.name}</h3>
      <Facts
        facts={[
          {
            label: "状態",
            values: [
              <>
                {connecting ? (
                  askAgain === undefined ? (
                    <Waiting line label={`${server.name} に接続中…`} />
                  ) : (
                    "最後に確認したときは接続中"
                  )
                ) : (
                  statusText(server)
                )}
                {working ? " — 処理中…" : ""}
              </>,
            ],
          },
          { label: "提供元", values: [server.source ?? "報告なし"] },
          ...(server.error === undefined
            ? []
            : [
                {
                  label: "理由",
                  values: [
                    <span className="mcp-detail-error">{server.error}</span>,
                  ],
                },
              ]),
        ]}
      />
      <div className="mcp-detail-actions">
        {connecting && askAgain !== undefined ? (
          <button type="button" className="mac-button" onClick={askAgain}>
            もう一度確認
          </button>
        ) : null}
        {server.actions.map((action) => (
          <button
            key={action}
            type="button"
            className="mac-button"
            disabled={
              working ||
              (action === "sign-in" &&
                (running || signingInElsewhere !== undefined))
            }
            onClick={() => {
              const done =
                action === "sign-in"
                  ? actions.signIn(server.name)
                  : actions.act(action, server.name);
              void done.catch(reportFailure);
            }}
          >
            {ACTION_WORDS[action]}
          </button>
        ))}
      </div>
      {signingInElsewhere === undefined ? null : (
        <p className="mac-caption">
          {`${signingInElsewhere} にサインイン中: サインインは一度に一つだけ。`}
        </p>
      )}
      {signIn === undefined ? null : (
        <SignInView signIn={signIn} actions={actions} />
      )}
    </div>
  );
}

/**
 * Text with every web URL in it (`model/urlText.ts`) a link that opens in
 * the default browser.
 */
function Linked({
  text,
  open,
}: {
  readonly text: string;
  readonly open: (url: string) => void;
}) {
  const parts = useMemo(() => {
    const out: { readonly text: string; readonly url: boolean }[] = [];
    let at = 0;
    for (const url of findUrls(text)) {
      if (!/^https?:\/\//iu.test(url.text)) continue;
      if (url.start > at)
        out.push({ text: text.slice(at, url.start), url: false });
      out.push({ text: url.text, url: true });
      at = url.end;
    }
    if (at < text.length) out.push({ text: text.slice(at), url: false });
    return out;
  }, [text]);
  return (
    <>
      {parts.map((part, index) =>
        part.url ? (
          <a
            key={index}
            href={part.text}
            onClick={(event) => {
              event.preventDefault();
              open(part.text);
            }}
          >
            {part.text}
          </a>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

function SignInView({
  signIn,
  actions,
}: {
  readonly signIn: McpSignIn;
  readonly actions: McpPanelActions;
}) {
  const { reportFailure } = actions;
  const [line, setLine] = useState("");
  const output = useRef<HTMLPreElement | null>(null);
  useEffect(() => {
    const element = output.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [signIn.output]);
  const running = signIn.phase === "running";
  const { callback } = signIn;
  return (
    <section
      className="mcp-sign-in"
      aria-label={`${signIn.server} へのサインイン`}
    >
      <h4 className="mcp-sign-in-title">
        {running
          ? `${signIn.server} にサインイン中…`
          : signIn.phase === "succeeded"
            ? `${signIn.server} にサインイン済み`
            : `${signIn.server} へのサインインに失敗`}
      </h4>
      <pre ref={output} className="mcp-sign-in-output">
        <Linked
          text={signIn.output}
          open={(url) => {
            void actions.openLink(url).catch(reportFailure);
          }}
        />
      </pre>
      {callback === undefined ? null : callback.kind === "forwarded" ? (
        <p className="mac-caption">
          {`サインイン中はこのマシンの localhost:${String(callback.port)} を ${callback.to} に転送し、ブラウザのリダイレクトが届くようにする。`}
        </p>
      ) : (
        <div className="mac-caption">
          <PickerProblem>
            {`localhost:${String(callback.port)} を転送できませんでした: ${callback.reason} 代わりに、ブラウザが最後に開いたアドレスを下に貼り付けてください。`}
          </PickerProblem>
        </div>
      )}
      {signIn.failure === undefined ? null : (
        <div className="mac-caption" role="alert">
          <PickerProblem>{signIn.failure}</PickerProblem>
        </div>
      )}
      {running ? (
        <form
          className="mcp-sign-in-input"
          onSubmit={(event) => {
            event.preventDefault();
            const typed = line;
            void actions.signInInput(typed).then(() => {
              setLine((now) => (now === typed ? "" : now));
            }, reportFailure);
          }}
        >
          <input
            type="text"
            className="mac-field"
            aria-label="サインインのプロンプトに入力"
            placeholder="コマンドに求められたら、ここにリダイレクト URL を貼り付け"
            value={line}
            onChange={(event) => setLine(event.target.value)}
          />
          <button type="submit" className="mac-button">
            送信
          </button>
          <button
            type="button"
            className="mac-button"
            onClick={() => void actions.cancelSignIn().catch(reportFailure)}
          >
            サインインをキャンセル
          </button>
        </form>
      ) : (
        <div className="mcp-detail-actions">
          <button
            type="button"
            className="mac-button"
            onClick={() => void actions.dismissSignIn().catch(reportFailure)}
          >
            了解
          </button>
        </div>
      )}
    </section>
  );
}
