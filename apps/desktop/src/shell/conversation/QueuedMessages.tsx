/**
 * The messages DevHub holds that wait (`Transcript.pending`, but for one on
 * its way, which is drawn where it will land), drawn at the end of the
 * transcript — after the activity line, in the same scroll as everything
 * else — in the order they go. They are words not yet sent, so they read
 * as the next lines of the conversation, and a long one scrolls away with the
 * rest instead of standing over it.
 *
 * The person's and DevHub's own (a template's, the Orchestrator's, an
 * extension's) are in one list: each is the bubble it will be once sent, with
 * whose it is said as it is then, not yet solid, under one quiet line that
 * says what it waits for and where. What can be done to it is at that line's
 * end, which stays put whatever the bubble's width is. Each can be sent now (a running turn takes
 * it in as it goes) or removed, and the person's changed in place. One open to be changed is held
 * by main, unsent, from Edit until Save or Cancel, and let go if it goes away
 * with it open; the caret starts at the end of its words, and the keyboard it
 * had is the composer's once it closes. A long one is cut
 * to a few lines (`Clip`), with Show all under it.
 *
 * What is being changed is part of the Agent's draft (`Composer`): the list
 * reports each open edit's words (`reportEdit`), and the keyboard leaving one
 * tells main the draft at once (`flushDraft`).
 */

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
import { PersonBubble } from "./UserView";
import { ClockIcon, CloseIcon, EditIcon, SendIcon } from "./icons";
import { useMessageKeys } from "./messageKeys";
import { submitKeys } from "../../editor/page/personKeymap";
import { SkillText } from "./skillTokens";
import { waitsForGoodTurn } from "../../model/conversationReadings";
import { saysNothing } from "../../model/draft";

/**
 * What a held message says about itself, in the one quiet line over its
 * bubble: that it is queued and where, that it is being changed, or why it
 * was not sent. What waits for more than its turn says for what, as it would
 * wait for no reason seen: one behind a message that was not sent, for the
 * person to decide about that one, since the order they were sent in is kept;
 * one of DevHub's under review, for its wording to be agreed to; one of
 * DevHub's after a turn that failed, for a turn that ends well; any while what
 * the Agent runs on may not be asked for more, for that, with what the person
 * can do (`Transcript.withheld`). The longer
 * account of what "queued" means is the line's tooltip (`PENDING_TOOLTIP`),
 * not a second line under every message.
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

/** What "queued" means, said once, under the pointer. */
export const PENDING_TOOLTIP =
  "実行中のターンの後、エージェントが受け取れるようになったら送信";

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
 * The held messages, oldest first; nothing when none is held. Drawn again
 * only when they or the state change, not with each delta of the answer
 * above them.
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
  /** Its changed words while one is open to be changed, else `undefined`: part of the draft. */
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

/**
 * One message DevHub holds, with what can be done to it: Send now, Edit (in
 * place: ⌘Return saves, Esc gives it up) and Remove.
 */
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
  /** A message before it was not sent: it waits until that one is sent or removed. */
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
            <PersonBubble origin={origin}>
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
