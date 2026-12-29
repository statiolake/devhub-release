/**
 * The Smart Buttons' automatic actions: the bolt, its panel, and when each
 * fires.
 */

import type { Corner } from "../../model/geometry";
import { ownBox } from "../cssZoom";
import type { AgentActionTrigger } from "../../model/agentActions";
import {
  isAutomaticTrigger,
  type AutomaticTrigger,
} from "../../model/automaticActions";
import type { AgentWire } from "../../ipc/appShell";
import type { AgentActionWire } from "../../ipc/agentActions";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Lingers } from "../motion";
import { leavesBy } from "../components/shell/leavesBy";
import { useOutsidePress } from "../window/outsidePress";
import { CheckMenuIntro, CheckRows } from "../components/CheckMenu";

/** When an automatic action fires, in a line, by its trigger. */
const FIRES_WHEN: Readonly<Record<AutomaticTrigger, string>> = {
  commit: "未コミットの変更が残ったターンの後",
  push: "ブランチに未プッシュのコミットがあるとき",
  unresolved_review_comments: "新しいレビューコメントが届いたとき",
  ci_failing: "CI が失敗し始めたとき",
};

/** `FIRES_WHEN` of `trigger`; undefined: no action of it is automatic. */
export function firesWhen(trigger: AgentActionTrigger): string | undefined {
  return isAutomaticTrigger(trigger) ? FIRES_WHEN[trigger] : undefined;
}

/**
 * The header's bolt and its panel: every action that may be automatic for
 * this Agent, each switch with what makes it fire — including the ones whose
 * button is not on screen now.
 */
export function AutomaticMenu({
  agent,
  choices,
  ticked,
  open,
  setOpen,
  set,
}: {
  readonly agent: AgentWire;
  readonly choices: readonly AgentActionWire[];
  readonly ticked: readonly string[];
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly set: (actionId: string, automatic: boolean) => Promise<unknown>;
}) {
  const own = useRef<HTMLSpanElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  // Where the panel was when it opened, in the window, by its own pixels. Toggling an action
  // adds or removes buttons and so moves the box; the panel stays put until
  // it is closed.
  const [frozen, setFrozen] = useState<Corner>();
  useLayoutEffect(() => {
    if (!open) {
      setFrozen(undefined);
      return;
    }
    if (menu.current === null || own.current === null) return;
    // As it is laid out over the button, not as it is drawn now: its entrance
    // has begun, lower and smaller than where it comes to rest.
    const { left, top } = ownBox(own.current);
    setFrozen({
      left: left + menu.current.offsetLeft,
      top: top + menu.current.offsetTop,
    });
  }, [open]);
  const count = choices.filter((choice) => ticked.includes(choice.id)).length;
  useOutsidePress(open, () => {
    setOpen(false);
  }, [own]);
  return (
    <span
      ref={own}
      className="smart-buttons-automatic"
      onKeyDown={(event) => {
        if (!open || !leavesBy(event)) return;
        // The keyboard goes back to what opened it, before its row goes.
        button.current?.focus();
        setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="mac-button smart-buttons-auto"
        data-size="small"
        aria-label="自動アクション"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={
          count > 0
            ? `${String(count)} 件を ${agent.name} に自動で送信 — 選択する`
            : `${agent.name} に自動で送るアクションを選択`
        }
        {...(count > 0 ? { "data-armed": "" } : {})}
        onClick={() => setOpen(!open)}
      >
        <BoltIcon />
        {count > 0 ? (
          <span className="smart-buttons-auto-count">{count}</span>
        ) : null}
      </button>
      <Lingers>
        {open ? (
          <div
            className="mac-float mac-menu smart-buttons-menu"
            data-over="control"
            role="menu"
            // Pressed between its rows, it has the keys: Escape closes it.
            tabIndex={-1}
            id={id}
            aria-label={`${agent.name} の自動アクション`}
            ref={menu}
            {...(frozen === undefined ? {} : { "data-frozen": "" })}
            style={
              frozen === undefined
                ? undefined
                : {
                    position: "fixed",
                    left: `${String(frozen.left)}px`,
                    top: `${String(frozen.top)}px`,
                    right: "auto",
                    bottom: "auto",
                  }
            }
          >
            <CheckMenuIntro>
              ボタンが出るのと同時に {agent.name} に自動で送信
            </CheckMenuIntro>
            <CheckRows
              options={choices.map((choice) => {
                const when = firesWhen(choice.trigger);
                return {
                  id: choice.id,
                  label: choice.displayName,
                  ...(when === undefined ? {} : { detail: when }),
                  on: ticked.includes(choice.id),
                };
              })}
              toggle={(id, on) => {
                void set(id, on);
              }}
            />
          </div>
        ) : null}
      </Lingers>
    </span>
  );
}

function BoltIcon() {
  return (
    <svg viewBox="0 0 10 12" width="10" height="12" aria-hidden="true">
      <path d="M6 0 0 7h4l-1 5 6-7H5z" />
    </svg>
  );
}
