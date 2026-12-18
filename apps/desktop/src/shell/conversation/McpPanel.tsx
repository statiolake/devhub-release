/**
 * The MCP panel of a GUI Agent: what `/mcp` opens.
 *
 * Every MCP server the Agent's CLI reports, how it stands and where it is
 * configured, and what can be done about it — the actions its adapter offers
 * (`McpServer.actions`), drawn as they are offered, so one panel serves
 * Claude and Codex alike without asking which it is drawing. The list is the
 * CLI's answer to the status request the panel makes as it opens and that
 * every action it takes makes again when it is done.
 *
 * A sign-in (`Transcript.mcpSignIn`) is the CLI's own `mcp login` running on
 * the Agent's machine: what it prints is drawn as it prints it, with its
 * URLs as links to the default browser, and a line typed under it goes to
 * the command's prompt — which is where the redirect URL is pasted back when
 * the browser cannot reach the command by itself.
 *
 * It is drawn as a sheet the way DevHub's pickers are — the same scrim,
 * heading, list and aside — but it is not a `Picker`: it is not a question
 * with one answer, it stays up while its actions run and their outcomes come
 * back, and its aside takes typing. What fails is said where it happened: a
 * request the CLI refused in the footer (`McpState.failure`), a sign-in that
 * failed in the sign-in, and a call that could not be made at all at the
 * page's root, like every other.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { floatLayer } from "../window/floats";
import type {
  McpAction,
  McpServer,
  McpSignIn,
  McpState,
} from "../../model/conversation";
import { findUrls } from "../../model/urlText";
import { useInitialFocus } from "../picker/initialFocus";
import { useKeysOffPanes } from "../window/keysOffPanes";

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

const ACTION_WORDS: Readonly<Record<McpAction, string>> = {
  "sign-in": "サインイン…",
  reconnect: "再接続",
  enable: "有効にする",
  disable: "無効にする",
};

/** How a server's status reads: DevHub's word, and the CLI's when DevHub has none. */
export function statusText(server: McpServer): string {
  return server.status === "unknown"
    ? `${STATUS_WORDS.unknown} (${server.said})`
    : STATUS_WORDS[server.status];
}

export function McpPanel({
  label,
  mcp,
  signIn,
  actions,
  onClose,
}: McpPanelProps) {
  const headingId = useId();
  const questionId = useId();
  const sheet = useInitialFocus<HTMLElement>();
  useKeysOffPanes();
  // A popup: over every view laid over this page while it is open.
  const { refresh, reportFailure } = actions;
  // Asked as it opens: what the CLI said last may be a turn old.
  useEffect(() => {
    void refresh().catch(reportFailure);
  }, [refresh, reportFailure]);

  const servers = mcp.servers;
  const [selected, setSelected] = useState<string | undefined>(signIn?.server);
  const current =
    servers?.find((server) => server.name === selected) ?? servers?.[0];

  const move = (delta: 1 | -1) => {
    if (servers === undefined || servers.length === 0) return;
    const at = servers.findIndex((server) => server.name === current?.name);
    const next = (at + delta + servers.length) % servers.length;
    setSelected(servers[next]!.name);
  };

  return createPortal(
    <div
      className="mac-dialog-scrim mac"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={sheet}
        tabIndex={-1}
        className="mac-dialog picker has-preview mcp-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={questionId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
            return;
          }
          // Typing in the sign-in's field is typing, not moving.
          if (event.target instanceof HTMLInputElement) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            move(event.key === "ArrowDown" ? 1 : -1);
          }
        }}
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
              <p className="picker-empty mac-caption" role="status">
                CLI に問い合わせ中…
              </p>
            ) : servers.length === 0 ? (
              <p className="picker-empty mac-caption" role="status">
                このエージェントには MCP サーバーが設定されていません。
              </p>
            ) : null}
            <ul
              className="mac-list picker-results"
              role="listbox"
              aria-label="MCP サーバー"
              hidden={servers === undefined || servers.length === 0}
            >
              {(servers ?? []).map((server) => (
                <li key={server.name}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={server.name === current?.name}
                    data-current={
                      server.name === current?.name ? "" : undefined
                    }
                    className="mac-list-row"
                    tabIndex={-1}
                    onClick={() => setSelected(server.name)}
                  >
                    <span
                      className={`mcp-status-dot mcp-status-${server.status}`}
                      aria-hidden="true"
                    />
                    <span className="mac-list-text">
                      <span className="mac-list-title">{server.name}</span>
                      <span className="mac-list-subtitle mac-caption">
                        {statusText(server)}
                        {server.source === undefined
                          ? ""
                          : ` · ${server.source}`}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <aside className="picker-aside">
            {current === undefined ? null : (
              <ServerDetail
                server={current}
                working={mcp.working.some(
                  (each) => each.server === current.name,
                )}
                signIn={signIn?.server === current.name ? signIn : undefined}
                signingInElsewhere={
                  signIn?.phase === "running" && signIn.server !== current.name
                    ? signIn.server
                    : undefined
                }
                actions={actions}
              />
            )}
          </aside>
        </div>
        <footer className="picker-footer">
          {mcp.failure === undefined && mcp.pluginErrors.length === 0 ? null : (
            <div className="picker-note mac-caption" role="status">
              {mcp.failure === undefined ? null : (
                <span className="picker-note-failure">{mcp.failure}</span>
              )}
              {mcp.pluginErrors.map((error) => (
                <span key={error.plugin} className="picker-note-failure">
                  {`プラグイン ${error.plugin} を読み込めませんでした: ${error.message}`}
                </span>
              ))}
            </div>
          )}
          <div className="picker-actions">
            <button type="button" className="mac-button" onClick={onClose}>
              閉じる
            </button>
          </div>
        </footer>
      </section>
    </div>,
    floatLayer(document),
  );
}

function ServerDetail({
  server,
  working,
  signIn,
  signingInElsewhere,
  actions,
}: {
  readonly server: McpServer;
  readonly working: boolean;
  readonly signIn: McpSignIn | undefined;
  readonly signingInElsewhere: string | undefined;
  readonly actions: McpPanelActions;
}) {
  const { reportFailure } = actions;
  const running = signIn?.phase === "running";
  return (
    <div className="mcp-detail">
      <h3 className="mcp-detail-name">{server.name}</h3>
      <dl className="mcp-detail-facts">
        <dt>状態</dt>
        <dd>
          {statusText(server)}
          {working ? " — 処理中…" : ""}
        </dd>
        <dt>提供元</dt>
        <dd>{server.source ?? "報告なし"}</dd>
        {server.error === undefined ? null : (
          <>
            <dt>理由</dt>
            <dd className="mcp-detail-error">{server.error}</dd>
          </>
        )}
      </dl>
      <div className="mcp-detail-actions">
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
          {`サインイン中はこの Mac の localhost:${String(callback.port)} を ${callback.to} に転送し、ブラウザのリダイレクトが届くようにする。`}
        </p>
      ) : (
        <p className="mac-caption picker-note-failure">
          {`localhost:${String(callback.port)} を転送できませんでした: ${callback.why} 代わりに、ブラウザが最後に開いたアドレスを下に貼り付けてください。`}
        </p>
      )}
      {signIn.failure === undefined ? null : (
        <p className="mac-caption picker-note-failure" role="alert">
          {signIn.failure}
        </p>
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
