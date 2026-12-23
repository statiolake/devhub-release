/**
 * What a notice is made of, drawn once: its mark, its summary, its detail
 * and its buttons (`docs/design-language.md`, "Notice and notice history").
 *
 * The notice on screen (`ToastStack.tsx`), its entry in the notification
 * history (`picker/NotificationHistory.tsx`) and a page's notice in a
 * window of its own or on the phone (`pageNotices/PageNoticesHere.tsx`)
 * are the same content with the same actions, so
 * all three draw these parts and differ only in what is at the summary's
 * end (`end`): the close on screen (`NoticeClose`), the time in the
 * history. The parts lay themselves on the grid of `.notice`
 * (`styles/toast.css`).
 */

import { isImeComposing } from "../../model/ime";
import { Answers } from "../components/shell/Answers";
import { useCopying } from "../components/shell/copying";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import {
  noticeLevelOf,
  type Notice,
  type NoticeButton,
} from "../../model/notice";
import type { NoticeTypedWire } from "../../ipc/notices";

export function NoticeParts({
  notice,
  end,
  onAct,
  done,
}: {
  readonly notice: Notice<NoticeButton>;
  /** What is at the summary's end: the close, or the time. */
  readonly end: ReactNode;
  /** Button `index` was pressed, with what is typed when the notice has an input. */
  readonly onAct: (index: number, typed?: NoticeTypedWire) => void;
  /** A button already pressed that left the notice as it was: it says so. */
  readonly done?: number;
}) {
  const copying = useCopying(done);
  // What is typed stays here until a button takes it: never in the
  // notice's words, and gone with the notice.
  const [text, setText] = useState("");
  const [remember, setRemember] = useState(false);
  const { input, actions = [] } = notice;
  const act = (index: number) => {
    onAct(index, input?.action === index ? { text, remember } : undefined);
  };
  const fieldId = useId();
  const buttons = actions.map((action, index) => (
    <button
      // The labels are the notice's own, in its order.
      key={`${String(index)}:${action.label}`}
      type="button"
      className="mac-button toast-action"
      {...(action.copies === true
        ? { "data-kind": "quiet", "data-size": "small" }
        : {})}
      // The button that takes what was typed: with nothing typed there is
      // nothing to answer with.
      disabled={input?.action === index && text === ""}
      onClick={() => {
        copying.pressed(action, index);
        act(index);
      }}
    >
      {copying.said(action, index)}
    </button>
  ));
  // What it offers to do is a button, however many there are. 「詳細をコピー」
  // answers nothing: it is quiet, with the detail it copies.
  const isCopy = (_: unknown, index: number) => actions[index]?.copies === true;
  const more = buttons.filter(isCopy);
  const answers = buttons.filter((one, index) => !isCopy(one, index));
  return (
    <>
      <span
        className={`toast-mark mac-severity mac-severity-${noticeLevelOf(notice)}`}
        aria-hidden="true"
      />
      <p className="toast-summary">{notice.summary}</p>
      {end}
      {/* The summary says what happened; the detail why, and what to do. */}
      {notice.detail ? <p className="toast-detail">{notice.detail}</p> : null}
      {more.length === 0 ? null : <div className="toast-more">{more}</div>}
      {input === undefined ? null : (
        <div className="toast-input">
          <label className="toast-input-label" htmlFor={fieldId}>
            {input.label}
          </label>
          <input
            id={fieldId}
            className="mac-field"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // Return in the field is the button it is for.
              if (event.key !== "Enter" || isImeComposing(event.nativeEvent))
                return;
              event.preventDefault();
              if (text !== "") act(input.action);
            }}
          />
          {input.remember === undefined ? null : (
            <label className="toast-input-remember">
              <input
                type="checkbox"
                className="mac-checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />
              {input.remember}
            </label>
          )}
        </div>
      )}
      {/* The answers, on a row of their own (`Answers`). None is a primary
          (a notice never has the keys), so they keep the notice's order,
          its own answer last (`NoticeBoard`), in a row and in a column. */}
      {answers.length === 0 ? null : (
        <Answers className="toast-actions" by={{ alternative: answers }} />
      )}
    </>
  );
}

/** The close at a notice's summary's end: the one small icon button. */
export function NoticeClose({ onClose }: { readonly onClose: () => void }) {
  return (
    <button
      type="button"
      className="mac-icon-button toast-close"
      aria-label="閉じる"
      onClick={onClose}
    >
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      </svg>
    </button>
  );
}
