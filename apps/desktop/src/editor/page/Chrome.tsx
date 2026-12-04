/**
 * What DevHub draws around the Monaco editors (`docs/editor.md` "The
 * chrome", decision 9): in the line of VS Code, never of a terminal. The
 * tab strip (one tab per tab page), a slim title over each window when the
 * tab page is split, the separators, the status bar along the bottom, the
 * command input while `:` `/` `?` is typed (`CommandLine.tsx`), a one-line
 * message in the status bar or, for an error, a notification
 * (`Messages.tsx`), a command's question (`Question.tsx`), and the panel
 * for a listing or an output (`Panel.tsx`). All of it is placed from
 * `frames.ts`, in DevHub's UI font; the editors themselves are the
 * controller's, outside React.
 *
 * The keys are the engine's: a tab, its close button and a window's title
 * answer the pointer (a press that does not take the focus from the
 * editor); from the keyboard the same are `gt` / `{N}gt`, `:tabclose {N}`
 * and `CTRL-W` (`docs/editor.md`).
 */

import { useSyncExternalStore, type MouseEvent } from "react";
import type { Rect } from "../session/layout";
import { box, CommandLine } from "./CommandLine";
import type { EditorController } from "./controller";
import { FileGlyph } from "./fileTree/icons";
import type {
  PageFrames,
  StatusBar as StatusBarState,
  StatusLine,
  TabLineItem,
} from "./frames";
import { Float } from "./Float";
import { Messages } from "./MessageOverlay";
import { Panel } from "./Panel";
import { Question } from "./Question";

export { COMMAND_LINE_INPUT } from "./CommandLine";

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
  const current = frames.windows.find((frame) => frame.current);
  return (
    <>
      {frames.tabStrip.height > 0 ? (
        <TabStrip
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
      <StatusBar
        rect={frames.statusBar}
        status={chrome.statusBar}
        message={
          chrome.message?.error === true || chrome.awaited !== undefined
            ? undefined
            : chrome.message?.text
        }
      />
      {chrome.question !== undefined ? (
        <Question area={frames.windowArea} question={chrome.question} />
      ) : chrome.message?.error === true && chrome.awaited === undefined ? (
        <Messages area={frames.windowArea} message={chrome.message} />
      ) : null}
      {chrome.awaited === undefined ? null : (
        <CommandLine
          rect={commandInputRect(
            chrome.awaited,
            frames,
            current?.editor ?? frames.windowArea,
          )}
          kind={chrome.awaited}
          start={chrome.lineStart}
          controller={controller}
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
      {chrome.pager === undefined ? null : (
        <Panel
          message={chrome.pager}
          area={frames.windowArea}
          controller={controller}
        />
      )}
    </>
  );
}

/** The command input's height. */
export const COMMAND_INPUT_HEIGHT = 34;

/**
 * Where the command input floats: `:` as VS Code's Quick Input, centred
 * over the tab strip; `/` and `?` as its find widget, at the right just
 * above the current window's text (over its title, or the strip). Neither
 * covers the text its preview ('incsearch', 'inccommand') lights.
 */
export function commandInputRect(
  kind: ":" | "/" | "?",
  frames: PageFrames,
  editor: Rect,
): Rect {
  const area = frames.windowArea;
  const top = frames.tabStrip.y + 1;
  if (kind === ":") {
    const width = Math.max(0, Math.min(600, area.width - 32));
    return {
      x: area.x + Math.round((area.width - width) / 2),
      y: top,
      width,
      height: COMMAND_INPUT_HEIGHT,
    };
  }
  const width = Math.max(0, Math.min(420, editor.width - 28));
  return {
    x: editor.x + editor.width - width - 14,
    y: Math.max(top, editor.y - COMMAND_INPUT_HEIGHT),
    width,
    height: COMMAND_INPUT_HEIGHT,
  };
}

/** The file's base name and the folder before it (`src/a.ts`: `a.ts`, `src`). */
function splitName(name: string): { base: string; folder: string } {
  const at = name.lastIndexOf("/");
  return at < 0
    ? { base: name, folder: "" }
    : { base: name.slice(at + 1), folder: name.slice(0, at) };
}

function CloseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m4.5 4.5 7 7m0-7-7 7"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function TabStrip({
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
    <div
      className="devhub-editor-tabs"
      role="tablist"
      aria-label="Tab pages"
      style={box(rect)}
      onMouseDown={keepFocus}
    >
      {tabs.map((tab) => {
        const { base, folder } = splitName(tab.label);
        const number = String(tab.index + 1);
        return (
          <div
            key={tab.index}
            className="devhub-editor-tab"
            role="tab"
            aria-selected={tab.current}
            title={`${tab.container ? "[container] " : ""}${tab.label}${tab.windows > 1 ? ` (${String(tab.windows)} windows)` : ""}  ·  ${number}gt`}
            data-modified={tab.modified ? "" : undefined}
            onClick={() => {
              controller.goToTabPage(tab.index);
            }}
          >
            <span className="devhub-editor-tab-icon">
              <FileGlyph />
            </span>
            <span className="devhub-editor-tab-label">{base}</span>
            {folder !== "" && (bases.get(base) ?? 0) > 1 ? (
              <span className="devhub-editor-tab-detail">{folder}</span>
            ) : null}
            {tab.container ? (
              <span className="devhub-editor-tab-detail">[container]</span>
            ) : null}
            {tab.windows > 1 ? (
              <span
                className="devhub-editor-tab-detail"
                aria-label={`${String(tab.windows)} windows`}
              >
                {tab.windows}
              </span>
            ) : null}
            <button
              type="button"
              tabIndex={-1}
              className="devhub-editor-tab-close"
              aria-label={`Close tab page ${number} (:tabclose ${number})`}
              title={`Close (:tabclose ${number})`}
              onClick={(event) => {
                event.stopPropagation();
                controller.closeTabPage(tab.index);
              }}
            >
              <span className="devhub-editor-tab-dot" aria-hidden="true" />
              <CloseGlyph />
            </button>
          </div>
        );
      })}
    </div>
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
        <span className="devhub-editor-title-dot" aria-label="modified" />
      ) : null}
      {status.flags.map((flag) => (
        <span key={flag} className="devhub-editor-title-flag">
          {flag}
        </span>
      ))}
    </div>
  );
}

/** VS Code's status bar: the mode, the file and a message on the left; the cursors, the position and the file's facts on the right. */
function StatusBar({
  rect,
  status,
  message,
}: {
  readonly rect: Rect;
  readonly status: StatusBarState | undefined;
  readonly message: string | undefined;
}) {
  return (
    <div
      className="devhub-editor-statusbar"
      role="status"
      style={box(rect)}
      onMouseDown={keepFocus}
    >
      {status ? (
        <>
          <span className="devhub-editor-statusbar-item devhub-editor-statusbar-mode">
            {status.mode}
          </span>
          {status.recording === undefined ? null : (
            <span className="devhub-editor-statusbar-item devhub-editor-statusbar-recording">
              {status.recording}
            </span>
          )}
          {status.waiting === undefined ? null : (
            <span
              className="devhub-editor-statusbar-item devhub-editor-statusbar-waiting"
              title={`Waiting for ${status.waiting}. Ctrl+C cancels; keys typed meanwhile run after the answer.`}
            >
              {status.waiting}
            </span>
          )}
          <span className="devhub-editor-statusbar-item devhub-editor-statusbar-name">
            <span className="devhub-editor-statusbar-name-text">
              {status.name}
            </span>
            {status.modified ? (
              <span className="devhub-editor-statusbar-flag">Modified</span>
            ) : null}
            {status.flags.map((flag) => (
              <span
                key={flag}
                className="devhub-editor-statusbar-flag"
                data-warn={flag === "Conflict" ? "" : undefined}
              >
                {flag}
              </span>
            ))}
          </span>
          {status.diagnostics === undefined ? null : (
            <span
              className="devhub-editor-statusbar-item devhub-editor-statusbar-diagnostics"
              data-error={status.diagnostics.errors ? "" : undefined}
              title={status.diagnostics.detail}
            >
              {status.diagnostics.label}
            </span>
          )}
        </>
      ) : null}
      <span className="devhub-editor-statusbar-item devhub-editor-statusbar-message devhub-editor-message">
        {message ?? ""}
      </span>
      {status ? (
        <>
          {status.hosts === undefined ? null : (
            <span
              className="devhub-editor-statusbar-item devhub-editor-statusbar-hosts"
              title={status.hosts.detail}
            >
              {status.hosts.label}
            </span>
          )}
          {status.largeFile === undefined ? null : (
            <span
              className="devhub-editor-statusbar-item devhub-editor-statusbar-large"
              title={status.largeFile.detail}
            >
              {status.largeFile.label}
            </span>
          )}
          {status.cursors === undefined ? null : (
            <span className="devhub-editor-statusbar-item">
              {status.cursors}
            </span>
          )}
          <span className="devhub-editor-statusbar-item">
            {status.position}
          </span>
          <span className="devhub-editor-statusbar-item">{status.indent}</span>
          <span className="devhub-editor-statusbar-item">
            {status.encoding}
          </span>
          <span className="devhub-editor-statusbar-item">{status.eol}</span>
          <span
            className="devhub-editor-statusbar-item devhub-editor-statusbar-language"
            title={status.servers?.detail}
          >
            {status.language}
            {status.servers === undefined ? null : (
              <span
                className="devhub-editor-statusbar-servers"
                data-tone={status.servers.tone}
              >
                {status.servers.label}
              </span>
            )}
          </span>
        </>
      ) : null}
    </div>
  );
}
