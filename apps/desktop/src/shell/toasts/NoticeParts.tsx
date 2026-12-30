/**
 * What a notice is made of, drawn once (`docs/design-language.md`, "Notice and
 * notice history"), for the notice on screen (`ToastStack.tsx`), its entry in
 * the notification history (`picker/NotificationHistory.tsx`) and a page's
 * notice in a window of its own or on the phone
 * (`pageNotices/PageNoticesHere.tsx`). They differ only in what is at the
 * summary's end (`end`). The parts lay themselves on the grid of `.notice`
 * (`styles/toast.css`).
 */

import { IconButton } from "../components/IconButton";
import { SeverityMark } from "../components/SeverityMark";
import { LineSign, CLOSE_SIGN } from "../components/signs";
import { entersBy } from "../components/shell/entersBy";
import { AnswerRow } from "../components/shell/Answers";
import { MaskedInput, useMasked } from "../components/MaskedInput";
import { useCopying } from "../components/shell/copying";
import type { ReactNode } from "react";
import {
  noticeLevelOf,
  type Wording,
  type Notice,
  type NoticeButton,
} from "../../model/notice";
import type { NoticeTypedWire } from "../../ipc/notices";

/**
 * A failure interrupts, since the person may be waiting on what it is about;
 * the rest does not.
 */
export const noticeRole = (notice: Wording): "alert" | "status" =>
  noticeLevelOf(notice) === "error" ? "alert" : "status";

export function NoticeParts({
  notice,
  end,
  onAct,
  done,
}: {
  readonly notice: Notice<NoticeButton>;
  /** What is at the summary's end: the close, or the time. */
  readonly end: ReactNode;
  readonly onAct: (index: number, typed?: NoticeTypedWire) => void;
  /** The button already pressed that left the notice as it was: it says so. */
  readonly done?: number;
}) {
  const copying = useCopying(done);
  // What is typed stays here until a button takes it: never in the notice's
  // words, and gone with the notice.
  const masked = useMasked();
  const { input, actions = [] } = notice;
  const act = (index: number) => {
    onAct(index, input?.action === index ? masked.typed : undefined);
  };
  const buttons = actions.map((action, index) => (
    <button
      // The labels are the notice's own, in its order.
      key={`${String(index)}:${action.label}`}
      type="button"
      className="mac-button toast-action"
      {...(action.copies === true
        ? { "data-kind": "quiet", "data-size": "small" }
        : {})}
      disabled={input?.action === index && masked.empty}
      onClick={() => {
        copying.pressed(action, index);
        act(index);
      }}
    >
      {copying.said(action, index)}
    </button>
  ));
  const isCopy = (_: unknown, index: number) => actions[index]?.copies === true;
  const more = buttons.filter(isCopy);
  const answers = buttons.filter((one, index) => !isCopy(one, index));
  return (
    <>
      <SeverityMark className="toast-mark" level={noticeLevelOf(notice)} />
      <p className="toast-summary">{notice.summary}</p>
      {end}
      {notice.detail ? <p className="toast-detail">{notice.detail}</p> : null}
      {more.length === 0 ? null : <div className="toast-more">{more}</div>}
      {input === undefined ? null : (
        <MaskedInput
          field={input}
          masked={masked}
          onKeyDown={(event) => {
            if (entersBy(event) && !masked.empty) act(input.action);
          }}
        />
      )}
      {answers.length === 0 ? null : (
        <AnswerRow className="toast-actions" by={{ alternative: answers }} />
      )}
    </>
  );
}

export function NoticeClose({ onClose }: { readonly onClose: () => void }) {
  return (
    <IconButton className="toast-close" label="閉じる" onPress={onClose}>
      <LineSign>{CLOSE_SIGN}</LineSign>
    </IconButton>
  );
}
