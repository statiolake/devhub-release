/**
 * What DevHub draws around the Monaco editors (`docs/editor.md` "The
 * chrome"): in the line of VS Code, never of a terminal. The
 * tab strip (one tab per tab page), a slim title over each window when the
 * tab page is split, the separators, the status bar along the bottom, the
 * command line while `:` `/` `?` is typed (`CommandLine.tsx`, drawn where
 * every command line is: `lineLayer.ts`), the message line over the status
 * bar (Vim's last line, which fades) and a command's question
 * (`Question.tsx`). A
 * command's output of more than one line is no chrome: it is a buffer in a
 * window (`session/output.ts`). An error is none of these:
 * it is DevHub's notice (`notices.ts`). All of it is placed from
 * `frames.ts`, in DevHub's UI font; the editors themselves are the
 * controller's, outside React.
 *
 * The keys are the engine's: a tab, its close button and a window's title
 * answer the pointer (a press that does not take the focus from the
 * editor); from the keyboard the same are `gt` / `{N}gt`, `:tabclose {N}`
 * and `CTRL-W` (`docs/editor.md`).
 */

import {
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Rect } from "../session/layout";
import { CommandLine } from "./CommandLine";
import type { EditorController } from "./controller";
import { FileGlyph } from "./fileTree/icons";
import {
  box,
  CONFLICT_FLAG,
  type Sash as SashFrame,
  type StatusBar as StatusBarState,
  type StatusLine,
  type TabLineItem,
} from "./frames";
import { Float } from "./Float";
import type { ServerItemState } from "./hosts";
import { Question } from "./Question";
import { TabStrip } from "../../shell/components/tabStrip/TabStrip";

/** A press on the chrome that leaves the focus where it is (the editor keeps the keys). */
const keepFocus = (event: MouseEvent) => {
  event.preventDefault();
};

export function Chrome({
  controller,
}: {
  readonly controller: EditorController;
}) {
  const chrome = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome(),
  );
  const { frames } = chrome;
  return (
    <>
      {frames.tabStrip.height > 0 ? (
        <EditorTabStrip
          rect={frames.tabStrip}
          tabs={chrome.tabs}
          controller={controller}
        />
      ) : null}
      {frames.windows.map((frame) => {
        const status = chrome.status.get(frame.window);
        return (
          <div key={frame.window}>
            {frame.separator ? (
              <div
                className="devhub-editor-separator"
                style={box(frame.separator)}
              />
            ) : null}
            {frame.title && status ? (
              <WindowTitle
                rect={frame.title}
                status={status}
                current={frame.current}
                onPress={() => {
                  controller.goToWindowOf(frame.window);
                }}
              />
            ) : null}
          </div>
        );
      })}
      {frames.sashes.map((sash) => (
        <Sash
          key={`${sash.border.path.join(".")}:${String(sash.border.index)}`}
          sash={sash}
          controller={controller}
        />
      ))}
      <MessageLine
        rect={frames.statusBar}
        message={chrome.awaited !== undefined ? undefined : chrome.message}
      />
      <StatusBar
        rect={frames.statusBar}
        status={chrome.statusBar}
        run={(line) => {
          controller.runLine(line);
        }}
        onCommand={(command) => {
          controller.runStatusCommand(command);
        }}
      />
      {chrome.question !== undefined ? (
        <Question area={frames.windowArea} question={chrome.question} />
      ) : null}
      {chrome.awaited === undefined ? null : (
        <CommandLine
          key={chrome.lineSerial}
          kind={chrome.awaited}
          start={chrome.lineStart}
          note={chrome.lineNote}
          context={controller.lineContext(chrome.awaited)}
        />
      )}
      {chrome.float === undefined ? null : (
        <Float
          parts={chrome.float.parts}
          anchor={chrome.float.anchor}
          area={frames.windowArea}
          prefer={chrome.float.prefer}
          focused={chrome.float.focused}
          ports={controller.floatPorts}
          onFocus={() => {
            controller.focusFloat();
          }}
          onClose={() => {
            controller.closeFloat();
          }}
        />
      )}
    </>
  );
}

/** The file's base name and the folder before it (`src/a.ts`: `a.ts`, `src`). */
function splitName(name: string): { base: string; folder: string } {
  const at = name.lastIndexOf("/");
  return at < 0
    ? { base: name, folder: "" }
    : { base: name.slice(at + 1), folder: name.slice(0, at) };
}

/**
 * The tab strip (one tab per tab page): the shared strip
 * (`shell/components/tabStrip/TabStrip.tsx`), its gestures the engine's —
 * a press goes to the tab page, the middle button or the close button
 * closes it (the last one cannot be: E784), a drag moves it, and a
 * double-click on the strip's empty part opens a new one (`:tabnew`).
 */
function EditorTabStrip({
  rect,
  tabs,
  controller,
}: {
  readonly rect: Rect;
  readonly tabs: readonly TabLineItem[];
  readonly controller: EditorController;
}) {
  // A base name two tabs share shows its folder too, as VS Code's does.
  const bases = new Map<string, number>();
  for (const tab of tabs) {
    const { base } = splitName(tab.label);
    bases.set(base, (bases.get(base) ?? 0) + 1);
  }
  return (
    <TabStrip
      label="タブページ"
      style={{ position: "absolute", ...box(rect) }}
      tabs={tabs.map((tab) => {
        const { base, folder } = splitName(tab.label);
        const number = String(tab.index + 1);
        return {
          key: String(tab.id),
          icon: <FileGlyph />,
          label: base,
          details: [
            ...(folder !== "" && (bases.get(base) ?? 0) > 1
              ? [{ text: folder }]
              : []),
            ...(tab.container ? [{ text: "[コンテナ]" }] : []),
            ...(tab.windows > 1
              ? [
                  {
                    text: String(tab.windows),
                    label: `ウインドウ ${String(tab.windows)} 個`,
                  },
                ]
              : []),
          ],
          current: tab.current,
          modified: tab.modified,
          title: `${tab.container ? "[コンテナ] " : ""}${tab.label}${tab.windows > 1 ? ` (ウインドウ ${String(tab.windows)} 個)` : ""}  ·  ${number}gt`,
          close: {
            label: `タブページ ${number} を閉じる (:tabclose ${number})`,
            title: `閉じる (:tabclose ${number})`,
            disabled: tabs.length === 1,
          },
        };
      })}
      onSelect={(index) => {
        controller.goToTabPage(tabs[index]!.index);
      }}
      onClose={(index) => {
        controller.closeTabPage(tabs[index]!.index);
      }}
      onMove={(from, to) => {
        controller.moveTabPage(tabs[from]!.index, tabs[to]!.index);
      }}
      onNew={() => {
        controller.newTabPage();
      }}
    />
  );
}

/**
 * A border between windows, to the pointer (VS Code's sash): dragged, it
 * moves the border, the neighbours resized and the focus left in the
 * editor; double-clicked, every window is made equal (`CTRL-W =`). The
 * resize pointer over it; the line itself is the separator or the title's
 * edge under it, lit in the accent while hovered or dragged.
 */
function Sash({
  sash,
  controller,
}: {
  readonly sash: SashFrame;
  readonly controller: EditorController;
}) {
  const across = sash.border.axis === "row";
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // No preventDefault: it would also cancel the press's mouse events;
    // the focus stays in the editor by `keepFocus` on mousedown.
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.dataset.dragging = "";
    const origin = (
      handle.offsetParent ?? handle.ownerDocument.body
    ).getBoundingClientRect();
    const at = (e: PointerEvent) =>
      across ? e.clientX - origin.left : e.clientY - origin.top;
    const move = (e: PointerEvent) => {
      controller.dragBorder(sash.border, at(e));
    };
    const end = (e: PointerEvent) => {
      handle.releasePointerCapture(e.pointerId);
      delete handle.dataset.dragging;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  return (
    <div
      className="devhub-editor-sash"
      data-axis={sash.border.axis}
      style={box(sash.rect)}
      onPointerDown={startDrag}
      onMouseDown={keepFocus}
      onDoubleClick={() => {
        controller.equalizeWindows();
      }}
    />
  );
}

/** A window's title with splits: its file as a breadcrumb, VS Code's look; the current one in the text's ink. */
function WindowTitle({
  rect,
  status,
  current,
  onPress,
}: {
  readonly rect: Rect;
  readonly status: StatusLine;
  readonly current: boolean;
  readonly onPress: () => void;
}) {
  const parts = status.name.split("/");
  return (
    <div
      className="devhub-editor-title"
      data-current={current ? "" : undefined}
      style={box(rect)}
      onMouseDown={keepFocus}
      onClick={onPress}
    >
      <span className="devhub-editor-title-icon">
        <FileGlyph />
      </span>
      {parts.map((part, i) => (
        <span
          key={i}
          className={
            i === parts.length - 1
              ? "devhub-editor-title-name"
              : "devhub-editor-title-folder"
          }
        >
          {part}
        </span>
      ))}
      {status.modified ? (
        <span className="devhub-editor-title-dot" aria-label="変更あり" />
      ) : null}
      {status.flags.map((flag) => (
        <span key={flag} className="devhub-editor-title-flag">
          {flag}
        </span>
      ))}
    </div>
  );
}

/** A server's state as its item's icon (`macos.css` `.mac-icon-*`, `.mac-severity-*`). */
const SERVER_ICONS: Readonly<Record<ServerItemState, string>> = {
  serving: "mac-icon mac-icon-check",
  busy: "mac-icon mac-icon-loading devhub-editor-spin",
  off: "mac-icon mac-icon-circle-slash",
  warning: "mac-severity mac-severity-warning",
  error: "mac-severity mac-severity-error",
};

/** A server's state in words, for its accessible name and tooltip. */
const SERVER_STATE_LABELS: Readonly<Record<ServerItemState, string>> = {
  serving: "実行中",
  busy: "処理中",
  off: "オフ",
  warning: "警告",
  error: "エラー",
};

/** The worst of some states, for the one item that stands for many servers. */
const STATE_RANK: readonly ServerItemState[] = [
  "error",
  "warning",
  "busy",
  "off",
  "serving",
];

/** More servers than this are one item (`言語サーバー 3`), not one each;
 *  a server whose part declares a command is always its own item. */
const SERVER_ITEMS_MAX = 2;

/**
 * The message line (`docs/design-language.md`, "Status bar and the message line"): what a
 * command says in one line (`:set ts?`, a count of changes), Vim's last
 * line drawn as a quiet line over the bottom of the window area, just above
 * the status bar, never one of the bar's items. It moves nothing and fades
 * after a while; the next message replaces it, a line that runs clears it.
 */
function MessageLine({
  rect,
  message,
}: {
  readonly rect: Rect;
  readonly message: string | undefined;
}) {
  if (message === undefined || message === "") return null;
  return (
    <div
      key={message}
      className="devhub-editor-messageline devhub-editor-message"
      role="status"
      style={{ left: rect.x, top: rect.y, maxWidth: rect.width }}
    >
      {message}
    </div>
  );
}

/**
 * VS Code's status bar (`docs/design-language.md`, "Status bar and the message line"): the mode,
 * the file on the left; the cursors, the position, the file's
 * facts and the language's servers on the right. Each item is an icon and a
 * word or a count (`.mac-status-item`); a state is its icon and tone, never
 * a sentence. An item that has more to say says it in its tooltip and opens
 * it when pressed — the same command line it runs (`lsp info`,
 * `diagnostics`, a part's own), so the keys and the `devhub` CLI reach it
 * by name.
 */
function StatusBar({
  rect,
  status,
  run,
  onCommand,
}: {
  readonly rect: Rect;
  readonly status: StatusBarState | undefined;
  /** Runs a command line, as typed after `:`. */
  readonly run: (line: string) => void;
  /** Runs a bound command (`ext:<owner/repo>:<id>`): a server's part's. */
  readonly onCommand: (command: string) => void;
}) {
  const servers = status?.servers;
  const all = servers?.items ?? [];
  const commanded = all.filter((one) => one.command !== undefined);
  const rest = all.filter((one) => one.command === undefined);
  const items = rest.length <= SERVER_ITEMS_MAX ? all : commanded;
  const folded = rest.length <= SERVER_ITEMS_MAX ? [] : rest;
  const worst =
    STATE_RANK.find((state) => folded.some((one) => one.state === state)) ??
    "serving";
  return (
    <div
      className="devhub-editor-statusbar"
      role="status"
      style={box(rect)}
      onMouseDown={keepFocus}
    >
      {status ? (
        <>
          <span className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-mode">
            {status.mode}
          </span>
          {status.recording === undefined ? null : (
            <span className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-recording">
              <span className="mac-icon mac-icon-record" aria-hidden="true" />
              {status.recording}
            </span>
          )}
          {status.waiting === undefined ? null : (
            <span
              className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-waiting"
              title={`${status.waiting} を待機中。Ctrl+C でキャンセル。待機中に入力したキーは応答の後に実行します。`}
            >
              <span
                className="mac-icon mac-icon-loading devhub-editor-spin"
                aria-hidden="true"
              />
              {status.waiting}
            </span>
          )}
          <span className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-name">
            <span className="devhub-editor-statusbar-name-text">
              {status.name}
            </span>
            {status.modified ? (
              <span className="devhub-editor-statusbar-flag">変更あり</span>
            ) : null}
            {status.flags.map((flag) => (
              <span
                key={flag}
                className="devhub-editor-statusbar-flag"
                data-warn={flag === CONFLICT_FLAG ? "" : undefined}
              >
                {flag}
              </span>
            ))}
          </span>
          {status.diagnostics === undefined ? null : (
            <button
              type="button"
              tabIndex={-1}
              className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-diagnostics"
              title={`${status.diagnostics.detail}（:diagnostics）`}
              aria-label={status.diagnostics.detail}
              onClick={() => {
                run("diagnostics");
              }}
            >
              <span
                className="mac-severity mac-severity-error"
                aria-hidden="true"
              />
              <span className="devhub-editor-statusbar-count">
                {status.diagnostics.errors}
              </span>
              <span
                className="mac-severity mac-severity-warning"
                aria-hidden="true"
              />
              <span className="devhub-editor-statusbar-count">
                {status.diagnostics.warnings}
              </span>
            </button>
          )}
        </>
      ) : null}
      <span className="devhub-editor-statusbar-spacer" />
      {status ? (
        <>
          {status.hosts === undefined ? null : (
            <span
              className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-hosts"
              data-tone="warning"
              title={status.hosts.detail}
            >
              <span className="mac-icon mac-icon-plug" aria-hidden="true" />
              {status.hosts.label}
            </span>
          )}
          {status.largeFile === undefined ? null : (
            <span
              className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-large"
              title={status.largeFile.detail}
            >
              {status.largeFile.label}
            </span>
          )}
          {status.cursors === undefined ? null : (
            <span className="mac-status-item devhub-editor-statusbar-item">
              {status.cursors}
            </span>
          )}
          <span className="mac-status-item devhub-editor-statusbar-item">
            {status.position}
          </span>
          <span className="mac-status-item devhub-editor-statusbar-item">
            {status.indent}
          </span>
          <span className="mac-status-item devhub-editor-statusbar-item">
            {status.encoding}
          </span>
          <span className="mac-status-item devhub-editor-statusbar-item">
            {status.eol}
          </span>
          {servers === undefined ? (
            <span className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-language">
              {status.language}
            </span>
          ) : (
            <button
              type="button"
              tabIndex={-1}
              className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-language"
              data-tone={servers.problems ? "warning" : undefined}
              title={`${servers.detail}（:lsp info）`}
              onClick={() => {
                run("lsp info");
              }}
            >
              {servers.problems ? (
                <span
                  className="mac-severity mac-severity-warning"
                  aria-hidden="true"
                />
              ) : null}
              {status.language}
            </button>
          )}
          {items.map((one) => (
            <button
              key={one.name}
              type="button"
              tabIndex={-1}
              className={`mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-server${one.command === undefined ? "" : " devhub-editor-statusbar-command"}`}
              data-name={one.name}
              data-state={one.state}
              data-tone={
                one.state === "error" || one.state === "warning"
                  ? one.state
                  : undefined
              }
              title={
                one.command === undefined
                  ? `${one.detail}（:lsp info）`
                  : one.detail
              }
              aria-label={`${one.name}: ${SERVER_STATE_LABELS[one.state]}`}
              onClick={() => {
                if (one.command === undefined) run("lsp info");
                else onCommand(one.command);
              }}
            >
              <span className={SERVER_ICONS[one.state]} aria-hidden="true" />
              {one.name}
            </button>
          ))}
          {folded.length === 0 ? null : (
            <button
              type="button"
              tabIndex={-1}
              className="mac-status-item devhub-editor-statusbar-item devhub-editor-statusbar-server"
              data-state={worst}
              data-tone={
                worst === "error" || worst === "warning" ? worst : undefined
              }
              title={`${servers?.detail ?? ""}（:lsp info）`}
              aria-label={`言語サーバー ${String(folded.length)}: ${SERVER_STATE_LABELS[worst]}`}
              onClick={() => {
                run("lsp info");
              }}
            >
              <span className={SERVER_ICONS[worst]} aria-hidden="true" />
              {`言語サーバー ${String(folded.length)}`}
            </button>
          )}
        </>
      ) : null}
    </div>
  );
}
