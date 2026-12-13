/**
 * What DevHub draws around the Monaco editors (`docs/editor.md` "The
 * chrome"): in the line of VS Code, never of a terminal. The
 * tab strip (one tab per tab page), a slim title over each window when the
 * tab page is split, the separators, the status bar along the bottom, the
 * command line while `:` `/` `?` is typed (`CommandLine.tsx`), a one-line
 * message in the status bar and a command's question (`Question.tsx`). A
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
  Fragment,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Rect } from "../session/layout";
import { box, CommandLine } from "./CommandLine";
import type { EditorController } from "./controller";
import { FileGlyph } from "./fileTree/icons";
import {
  CONFLICT_FLAG,
  type PageFrames,
  type Sash as SashFrame,
  type StatusBar as StatusBarState,
  type StatusLine,
  type TabLineItem,
} from "./frames";
import { Float } from "./Float";
import { Question } from "./Question";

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
      {frames.sashes.map((sash) => (
        <Sash
          key={`${sash.border.path.join(".")}:${String(sash.border.index)}`}
          sash={sash}
          controller={controller}
        />
      ))}
      <StatusBar
        rect={frames.statusBar}
        status={chrome.statusBar}
        message={chrome.awaited !== undefined ? undefined : chrome.message}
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
          rect={commandInputRect(
            chrome.awaited,
            frames,
            current?.editor ?? frames.windowArea,
          )}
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

/** The command input's height. */
export const COMMAND_INPUT_HEIGHT = 34;

/**
 * Where the command input floats: `:` as VS Code's Quick Input, centred
 * over the tab strip; `/` and `?` as its find widget, at the right just
 * above the current window's text (over its title, or the strip). Neither
 * covers the text its preview (`editor.incremental_search`, `editor.incremental_command`) lights.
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

/** Where a tab being dragged would go: before tab `slot` (the tab count: after the last). */
interface TabDrag {
  readonly from: number;
  readonly slot: number;
}

/** How far the pointer moves with the button held before a press on a tab is a drag. */
const DRAG_THRESHOLD = 4;

/**
 * The tab strip (one tab per tab page), to the pointer as VS Code's: a
 * press goes to the tab page, the middle button or the close button (shown
 * on the current tab and under the pointer; a dot in its place when the
 * page holds a modified buffer) closes it, a drag along the strip moves it
 * (a line where it would go), and a double-click on the strip's empty part
 * opens a new tab page (`:tabnew`). None of it takes the focus from the
 * editor.
 */
function TabStrip({
  rect,
  tabs,
  controller,
}: {
  readonly rect: Rect;
  readonly tabs: readonly TabLineItem[];
  readonly controller: EditorController;
}) {
  const [drag, setDrag] = useState<TabDrag | undefined>(undefined);
  const dragged = useRef(false);
  // A base name two tabs share shows its folder too, as VS Code's does.
  const bases = new Map<string, number>();
  for (const tab of tabs) {
    const { base } = splitName(tab.label);
    bases.set(base, (bases.get(base) ?? 0) + 1);
  }
  const startDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    from: number,
  ) => {
    if (event.button !== 0) return;
    const strip = event.currentTarget.parentElement;
    if (!strip) return;
    const startX = event.clientX;
    const pointer = event.pointerId;
    dragged.current = false;
    let slot: number | undefined;
    const slotAt = (x: number) =>
      [...strip.querySelectorAll(".devhub-editor-tab")].filter((tab) => {
        const r = tab.getBoundingClientRect();
        return r.left + r.width / 2 < x;
      }).length;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (!dragged.current && Math.abs(e.clientX - startX) < DRAG_THRESHOLD)
        return;
      if (!dragged.current) {
        dragged.current = true;
        strip.setPointerCapture(pointer);
      }
      const next = slotAt(e.clientX);
      if (next !== slot) {
        slot = next;
        setDrag({ from, slot: next });
      }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      strip.removeEventListener("pointermove", move);
      strip.removeEventListener("pointerup", end);
      strip.removeEventListener("pointercancel", end);
      if (strip.hasPointerCapture(pointer))
        strip.releasePointerCapture(pointer);
      setDrag(undefined);
      if (dragged.current && slot !== undefined && e.type === "pointerup") {
        controller.moveTabPage(from, slot > from ? slot - 1 : slot);
      }
    };
    strip.addEventListener("pointermove", move);
    strip.addEventListener("pointerup", end);
    strip.addEventListener("pointercancel", end);
  };
  return (
    <div
      className="devhub-editor-tabs"
      role="tablist"
      aria-label="タブページ"
      style={box(rect)}
      onMouseDown={keepFocus}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) controller.newTabPage();
      }}
    >
      {tabs.map((tab) => {
        const { base, folder } = splitName(tab.label);
        const number = String(tab.index + 1);
        const drop =
          drag === undefined ||
          drag.slot === drag.from ||
          drag.slot === drag.from + 1
            ? undefined
            : drag.slot === tab.index
              ? "before"
              : drag.slot === tabs.length && tab.index === tabs.length - 1
                ? "after"
                : undefined;
        return (
          <div
            key={tab.id}
            className="devhub-editor-tab"
            role="tab"
            aria-selected={tab.current}
            title={`${tab.container ? "[コンテナ] " : ""}${tab.label}${tab.windows > 1 ? ` (ウインドウ ${String(tab.windows)} 個)` : ""}  ·  ${number}gt`}
            data-modified={tab.modified ? "" : undefined}
            data-dragged={drag?.from === tab.index ? "" : undefined}
            data-drop={drop}
            onPointerDown={(event) => {
              startDrag(event, tab.index);
            }}
            onClick={() => {
              if (dragged.current) {
                dragged.current = false;
                return;
              }
              controller.goToTabPage(tab.index);
            }}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              if (tabs.length > 1) controller.closeTabPage(tab.index);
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
              <span className="devhub-editor-tab-detail">[コンテナ]</span>
            ) : null}
            {tab.windows > 1 ? (
              <span
                className="devhub-editor-tab-detail"
                aria-label={`ウインドウ ${String(tab.windows)} 個`}
              >
                {tab.windows}
              </span>
            ) : null}
            <button
              type="button"
              tabIndex={-1}
              className="devhub-editor-tab-close"
              // The last tab page cannot be closed (E784): only its dot.
              disabled={tabs.length === 1}
              aria-label={`タブページ ${number} を閉じる (:tabclose ${number})`}
              title={`閉じる (:tabclose ${number})`}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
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

/** VS Code's status bar: the mode, the file and a message on the left; the cursors, the position and the file's facts on the right. */
function StatusBar({
  rect,
  status,
  message,
  onCommand,
}: {
  readonly rect: Rect;
  readonly status: StatusBarState | undefined;
  readonly message: string | undefined;
  /** A server's word was clicked: the command its part declared. */
  readonly onCommand: (command: string) => void;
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
              title={`${status.waiting} を待機中。Ctrl+C でキャンセル。待機中に入力したキーは応答の後に実行します。`}
            >
              {status.waiting}
            </span>
          )}
          <span className="devhub-editor-statusbar-item devhub-editor-statusbar-name">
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
                {status.servers.parts.map((part, at) => (
                  <Fragment key={at}>
                    {at === 0 ? null : ", "}
                    {part.command === undefined ? (
                      part.text
                    ) : (
                      <button
                        type="button"
                        className="devhub-editor-statusbar-command"
                        onClick={() => {
                          onCommand(part.command!);
                        }}
                      >
                        {part.text}
                      </button>
                    )}
                  </Fragment>
                ))}
              </span>
            )}
          </span>
        </>
      ) : null}
    </div>
  );
}
