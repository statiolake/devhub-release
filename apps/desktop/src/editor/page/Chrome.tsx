/**
 * What DevHub draws around the Monaco editors (`docs/editor.md` "The
 * command line, messages and status lines"): the tab line, each window's
 * status line and separator, and the command line row, all placed from
 * `frames.ts`. The editors themselves are the controller's, outside React.
 *
 * The command line row is the command line while one is typed
 * (`CommandLine.tsx`) and the message row otherwise (`Messages.tsx`); the
 * pager (`Pager.tsx`) opens over the bottom of the page for a message of
 * more than one line.
 */

import { useSyncExternalStore } from "react";
import type { Rect } from "../session/layout";
import { box, CommandLine } from "./CommandLine";
import type { EditorController } from "./controller";
import { Messages } from "./Messages";
import { Question } from "./Question";
import { Pager } from "./Pager";
import type { StatusLine, TabLineItem } from "./frames";

export { COMMAND_LINE_INPUT } from "./CommandLine";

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
      {frames.tabLine && chrome.tabs ? (
        <TabLine rect={frames.tabLine} tabs={chrome.tabs} />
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
            {status ? (
              <Status
                rect={frame.status}
                status={status}
                current={frame.current}
              />
            ) : null}
          </div>
        );
      })}
      {chrome.question !== undefined ? (
        <Question rect={frames.commandLine} question={chrome.question} />
      ) : chrome.awaited === undefined ? (
        <Messages rect={frames.commandLine} message={chrome.message} />
      ) : (
        <CommandLine
          rect={frames.commandLine}
          kind={chrome.awaited}
          start={chrome.lineStart}
          controller={controller}
        />
      )}
      {chrome.pager === undefined ? null : (
        <Pager text={chrome.pager} page={frames.page} controller={controller} />
      )}
    </>
  );
}

function TabLine({
  rect,
  tabs,
}: {
  readonly rect: Rect;
  readonly tabs: readonly TabLineItem[];
}) {
  return (
    <div className="devhub-editor-tabline" role="tablist" style={box(rect)}>
      {tabs.map((tab) => (
        <div
          key={tab.index}
          className="devhub-editor-tab"
          role="tab"
          aria-selected={tab.current}
        >
          {tab.windows > 1 ? <span>{tab.windows}</span> : null}
          {tab.modified ? <span>+</span> : null}
          <span>{tab.label}</span>
        </div>
      ))}
    </div>
  );
}

function Status({
  rect,
  status,
  current,
}: {
  readonly rect: Rect;
  readonly status: StatusLine;
  readonly current: boolean;
}) {
  return (
    <div
      className="devhub-editor-status"
      data-current={current ? "" : undefined}
      style={box(rect)}
    >
      {status.mode === "" ? null : (
        <span className="devhub-editor-status-mode">{status.mode}</span>
      )}
      <span className="devhub-editor-status-name">{status.name}</span>
      {status.flags.map((flag) => (
        <span key={flag}>{flag}</span>
      ))}
      <span className="devhub-editor-status-fill" />
      {status.cursors === undefined ? null : <span>{status.cursors}</span>}
      <span>{status.position}</span>
    </div>
  );
}
