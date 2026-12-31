/**
 * The messages DevHub holds that wait (`Transcript.pending`, but for one on its
 * way, which is drawn where it will land), at the end of the transcript in the
 * order they go (docs/agent-gui.md, "Messages that wait, and sending one into a
 * turn").
 */

import { ONCE_IT_CAN_TAKE } from "../../model/agentLoop";
import { AskButton } from "../components/AskButton";
import { BusyGlyph } from "../components/BusyGlyph";
import { busyMarks } from "../components/busyMarks";
import { caretToEnd } from "../fieldCaret";
import { leavesBy } from "../components/shell/leavesBy";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  standsHeld,
  type PendingId,
  type PendingMessage,
  type Transcript,
  waitsFor,
  heldFailure,
  goesNow,
  originOf,
} from "../../model/conversation";
import { AnswerRow } from "../components/shell/Answers";
import { Clip } from "./Clip";
import {
  useConversationActions,
  useFocusComposer,
} from "./ConversationContext";
import { ImageStrip } from "./EntryParts";
import { ORIGIN_NOTES, PersonBubble } from "./UserView";
import { ClockIcon, CloseIcon, EditIcon, SendIcon } from "./icons";
import { useMessageKeys } from "./messageKeys";
import { submitKeys } from "../../editor/page/personKeymap";
import { SkillText } from "./skillTokens";
import { waitsForGoodTurn } from "../../model/conversationReadings";
import { saysNothing } from "../../model/draft";

/**
 * What a held message says about itself, in the one quiet line over its bubble.
 * What waits for more than its turn says for what, as it would wait for no
 * reason seen.
 */
export function pendingStatus(
  message: PendingMessage,
  position: number,
  total: number,
  editing: boolean,
  behindUnsent: boolean,
  unasked: boolean,
  afterFailure: boolean,
  withheld: string | undefined,
): string {
  const waitsOn = waitsFor(message);
  if (waitsOn.kind === "stands") return `未送信: ${waitsOn.failure}`;
  if (waitsOn.kind === "again")
    return `未送信（自動で送り直します）: ${waitsOn.failure}`;
  if (editing || message.state.kind === "open")
    return "編集中 · 保存するまで送信しない";
  const waits = total > 1 ? `待機中 · ${position}/${total}` : "待機中";
  if (waitsOn.kind === "review") return `${waits} · 文面の確認待ち`;
  if (behindUnsent)
    return `${waits} · 前にある未送信のメッセージを送るか削除すると送信`;
  if (unasked) return `${waits} · 次のメッセージと一緒に送信`;
  if (waitsForGoodTurn(message, afterFailure))
    return `${waits} · ターンが失敗しているため、次のターンが正常に終わると送信`;
  if (withheld !== undefined) return `${waits} · ${withheld}`;
  return waits;
}

export const PENDING_TOOLTIP = `実行中のターンの後、${ONCE_IT_CAN_TAKE}送信`;

export type ReportEdit = (
  pending: PendingId,
  words: string | undefined,
) => void;

/**
 * The words of each held message open to be changed, kept where both the
 * list and the composer (whose draft they are part of) can read them.
 */
export function usePendingEdits(): {
  readonly edits: ReadonlyMap<PendingId, string>;
  readonly reportEdit: ReportEdit;
} {
  const [edits, setEdits] = useState<ReadonlyMap<PendingId, string>>(
    () => new Map(),
  );
  const reportEdit = useCallback<ReportEdit>(
    (pending, words) =>
      setEdits((current) => {
        if (current.get(pending) === words) return current;
        const next = new Map(current);
        if (words === undefined) next.delete(pending);
        else next.set(pending, words);
        return next;
      }),
    [],
  );
  return { edits, reportEdit };
}

/**
 * Drawn again only when they or the state change, not with each delta of the
 * answer above them.
 */
export const QueuedMessages = memo(function QueuedMessages({
  pending,
  state,
  unasked,
  afterFailure,
  withheld,
  reportEdit,
  flushDraft,
}: Pick<Transcript, "pending" | "state" | "unasked" | "withheld"> & {
  /** The last turn failed (`lastEnd`): DevHub's own wait until one has ended well. */
  readonly afterFailure: boolean;
  /**
   * The words of one while it is open to be changed, else `undefined`: part of
   * the draft.
   */
  readonly reportEdit: ReportEdit;
  /** Tell main the draft now: the keyboard left a message being changed. */
  readonly flushDraft: () => void;
}) {
  if (pending.length === 0) return null;
  return (
    <ol
      className="conversation-pending"
      aria-label="送信待ち"
      onBlur={flushDraft}
    >
      {pending.map((message, index) => (
        <PendingItem
          key={message.id}
          message={message}
          position={index + 1}
          total={pending.length}
          behindUnsent={pending.slice(0, index).some(standsHeld)}
          afterFailure={afterFailure}
          withheld={withheld}
          unasked={unasked}
          canSendNow={goesNow(message, state)}
          reportEdit={reportEdit}
        />
      ))}
    </ol>
  );
});

function PendingItem({
  message,
  position,
  total,
  behindUnsent,
  unasked,
  afterFailure,
  withheld,
  canSendNow,
  reportEdit,
}: Pick<Transcript, "unasked" | "withheld"> & {
  readonly message: PendingMessage;
  /** Its place in the queue, from 1. */
  readonly position: number;
  readonly total: number;
  readonly behindUnsent: boolean;
  readonly afterFailure: boolean;
  readonly canSendNow: boolean;
  readonly reportEdit: ReportEdit;
}) {
  const {
    startEditingPending,
    editPending,
    stopEditingPending,
    removePending,
    sendPendingNow,
    reportFailure,
  } = useConversationActions();
  const focusComposer = useFocusComposer();
  const origin = originOf(message);
  const [draft, setDraft] = useState<string | undefined>(undefined);
  useEffect(() => {
    reportEdit(message.id, draft);
  }, [reportEdit, message.id, draft]);
  useEffect(
    () => () => reportEdit(message.id, undefined),
    [reportEdit, message.id],
  );
  // Main holds the message while the editor is open; the list going away
  // with it open lets go, so it is not held for an edit nobody finishes.
  const editing = useRef(false);
  editing.current = draft !== undefined;
  const release = useRef<() => void>(() => undefined);
  release.current = () => {
    void stopEditingPending(message.id).catch(reportFailure);
  };
  const drawn = useRef(true);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
      if (editing.current) release.current();
    };
  }, []);
  const open = () =>
    startEditingPending(message.id).then(() => {
      // The list went away while main was asked: nobody is changing it.
      if (drawn.current) setDraft(message.text);
      else release.current();
    });
  const item = useRef<HTMLLIElement>(null);
  /** What of it closes hands the keyboard, if it has it, to the composer. */
  const handOn = useCallback(() => {
    if (item.current?.contains(document.activeElement) === true)
      focusComposer();
  }, [focusComposer]);
  useLayoutEffect(() => handOn, [handOn]);
  const close = () => {
    handOn();
    setDraft(undefined);
  };
  const cancel = () => {
    close();
    release.current();
  };
  // While they are on their way to main the words stand as they went: more
  // typed then would go with the field that closes.
  const [saving, setSaving] = useState(false);
  const save = () => {
    if (draft === undefined || saving) return;
    setSaving(true);
    void (
      saysNothing(draft, message.images)
        ? removePending(message.id)
        : editPending(message.id, draft).then(close)
    )
      .catch(reportFailure)
      .finally(() => setSaving(false));
  };
  const keys = useMessageKeys(save, (event) => {
    if (leavesBy(event)) cancel();
  });
  return (
    <li
      ref={item}
      className="conversation-pending-item"
      data-failed={heldFailure(message) !== undefined || undefined}
      data-editing={draft !== undefined || undefined}
    >
      <div
        className="conversation-pending-label"
        title={heldFailure(message) === undefined ? PENDING_TOOLTIP : undefined}
        // What the page says about the message, not its words: not found.
        data-find-skip=""
      >
        <ClockIcon />
        <span className="conversation-pending-status">
          {pendingStatus(
            message,
            position,
            total,
            draft !== undefined,
            behindUnsent,
            unasked,
            afterFailure,
            withheld,
          )}
        </span>
        {draft === undefined ? (
          <div className="conversation-pending-actions">
            <AskButton
              icon={{
                label: "今すぐ送信",
                tip: "今すぐ送信 — 実行中のターンが途中で受け取る",
                small: true,
              }}
              className="conversation-pending-now"
              disabled={!canSendNow}
              ask={() => sendPendingNow(message.id)}
              failed={reportFailure}
            >
              <SendIcon />
            </AskButton>
            {message.devhub === undefined ? (
              <AskButton
                icon={{ label: "編集", small: true }}
                className="conversation-pending-edit"
                ask={open}
                failed={reportFailure}
              >
                <EditIcon />
              </AskButton>
            ) : null}
            <AskButton
              icon={{ label: "削除", small: true }}
              className="conversation-pending-remove"
              ask={() => removePending(message.id)}
              failed={reportFailure}
            >
              <CloseIcon />
            </AskButton>
          </div>
        ) : null}
      </div>
      <div className="conversation-pending-row">
        <div className="conversation-user" data-origin={origin}>
          <ImageStrip images={message.images} />
          {draft === undefined ? (
            <PersonBubble note={ORIGIN_NOTES[origin]}>
              {message.text !== "" ? (
                <Clip>
                  <SkillText text={message.text} />
                </Clip>
              ) : null}
            </PersonBubble>
          ) : (
            <textarea
              data-draft=""
              className="mac-field mac-field-grows conversation-pending-input"
              data-size="panel"
              aria-label="送信待ちのメッセージ"
              rows={3}
              value={draft}
              readOnly={saving}
              autoFocus
              onFocus={(event) => {
                caretToEnd(event.currentTarget);
              }}
              onChange={(event) => setDraft(event.target.value)}
              {...keys}
            />
          )}
        </div>
      </div>
      {draft === undefined ? null : (
        <AnswerRow
          className="conversation-pending-footer"
          by={{
            cancel: (
              <button
                type="button"
                className="mac-button conversation-pending-cancel"
                onClick={cancel}
              >
                キャンセル
              </button>
            ),
            default: (
              <button
                type="button"
                className="mac-button conversation-pending-save"
                data-kind="primary"
                title={`保存（${submitKeys()}）`}
                {...busyMarks(saving)}
                onClick={save}
              >
                <BusyGlyph>保存</BusyGlyph>
              </button>
            ),
          }}
        />
      )}
    </li>
  );
}
