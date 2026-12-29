/**
 * What the page says while it is out of touch with DevHub (`docs/web-ui.md`,
 * "When the phone is out of touch"): over each pane, in its bar, that what
 * is on screen is of a while ago and the page is getting back; and as
 * notices, what the person can do about it.
 */

import { clockTime } from "../model/clockTime";
import { RESTARTED, CONNECTING } from "./linkWords";
import { RETRY_LABEL } from "../model/noticeWords";
import { createContext, useContext, useSyncExternalStore } from "react";
import { Waiting } from "../shell/components/shell/SurfaceState";
import type { PageNotice } from "../shell/pageNotices/registry";
import type { Calls } from "./calls";
import type { Link, LinkState } from "./link";
import { shownAsOf } from "../model/machineSilence";

export interface Touch {
  readonly link: Pick<Link, "state" | "subscribe" | "connect">;
  readonly calls: Pick<Calls, "waiting" | "subscribe" | "retry" | "giveUp">;
  /** Begins the page again, with the DevHub that runs now. */
  readonly reload: () => void;
}

const TouchContext = createContext<Touch | undefined>(undefined);
export const TouchProvider = TouchContext.Provider;

function useTouch(): Touch {
  const touch = useContext(TouchContext);
  if (touch === undefined)
    throw new Error("the page's way to DevHub is not given to its components");
  return touch;
}

function useLinkState(): LinkState {
  const { link } = useTouch();
  return useSyncExternalStore(link.subscribe, link.state);
}

/**
 * The second line of a pane's bar: what the pane is of, or, while the page
 * is behind, that. The one wait, over the words it stands in for: they go as
 * it comes, so a page found current again before `--wait-after` was never
 * seen to be behind.
 */
export function BarLine({ subtitle }: { readonly subtitle?: string }) {
  const state = useLinkState();
  if (state.kind === "replaced")
    return (
      <p role="status">
        DevHub の再起動前（{clockTime(state.since, Date.now())}）の表示
      </p>
    );
  const behind = state.kind === "behind";
  if (!behind && subtitle === undefined) return null;
  return (
    <p className="web-bar-line">
      {subtitle === undefined ? null : (
        <span data-waited={behind ? "" : undefined}>{subtitle}</span>
      )}
      {behind ? (
        <Waiting
          line
          label={`${CONNECTING} ${shownAsOf(state.since, Date.now())}`}
        />
      ) : null}
    </p>
  );
}

/** What stands about the page's way to DevHub, for its stack of notices. */
export function useTouchNotices(): readonly PageNotice[] {
  const { link, calls, reload } = useTouch();
  const state = useLinkState();
  const waiting = useSyncExternalStore(calls.subscribe, calls.waiting);
  const notices: PageNotice[] = [];
  if (state.kind === "behind" && state.reason !== undefined)
    notices.push({
      key: "link",
      level: "error",
      summary: "DevHub から最新の状態を受け取れません。",
      detail: `${state.reason}表示は ${clockTime(state.since, Date.now())} 時点のものです。自動で接続し直しています。`,
      actions: [{ label: "今すぐ再接続", run: link.connect }],
    });
  if (state.kind === "replaced")
    notices.push({
      key: "replaced",
      level: "info",
      summary: state.anotherBuild ? "DevHub が新しくなりました。" : RESTARTED,
      detail: `${
        state.anotherBuild
          ? "このページは前の版なので、表示は更新されず、操作も受け付けられません。"
          : "表示は再起動の前のものです。"
      }送っていない入力や、まだ読んでいない通知、答えを待っている操作が失われないように、自動では再読み込みしていません。確かめてから再読み込みしてください。`,
      actions: [{ label: "再読み込み", run: reload }],
    });
  if (waiting !== undefined)
    notices.push({
      key: "calls",
      level: "error",
      summary: waiting.summary,
      detail: `${waiting.detail}${waiting.count > 1 ? `待っている操作は ${String(waiting.count)} 件です。` : ""}再試行しても、同じ操作が二度行われることはありません。`,
      actions: [
        { label: "やめる", run: calls.giveUp },
        { label: RETRY_LABEL, run: calls.retry },
      ],
    });
  return notices;
}
