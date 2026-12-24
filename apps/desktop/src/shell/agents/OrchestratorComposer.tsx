/**
 * What the person writes on the board: the answer to an escalation, and an
 * instruction about a task — each with pictures (`docs/orchestrator.md`,
 * "The task popover's composer" and "Pictures with the person's words").
 *
 * It is the conversation's composer (`conversation/MessageBox.tsx`), the
 * one box a message is written in, without a conversation's setting
 * pickers; only where the message goes differs. A task popover ends with
 * it, held at its foot (`.orchestrator-popover-foot`, sticky on
 * `--z-sticky`) while the rest scrolls above it:
 *
 * - a question pending: the answer to it;
 * - none: the instruction about the task.
 *
 * Nothing on screen says which: the field, its placeholder and Send name
 * whom it goes to (`!N`, `%M`), and nothing else needs saying.
 *
 * Pictures are pasted or dropped on the box, or picked with the picture
 * button (the phone's page: a phone pastes and drops none), as in the
 * conversation's composer (`readImages`, `Attachments`): thumbnails over the
 * field, each with its own Remove, and a picture opens large from its
 * thumbnail. Each is also placed in the words by its file name
 * (`![name](name)`, a name no other picture of the message has), where the
 * person moves it and says what it shows; Remove takes the reference out
 * too. They go as their bytes (`PictureUpload`), kept once in main, which
 * points each reference at the copy and refuses a picture the words no
 * longer place. Files dropped on the Orchestrator's page are asked about as
 * on an Agent's (`pageDrops/agentDrop.ts`): their paths as they are, copied
 * into the task's Workspace, or attached as pictures.
 */

import { escalationRef } from "../../model/raised";
import { taskMark, type TaskId } from "../../model/orchestrationIds";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { CredentialQuestionWire } from "../../ipc/appShell";
import type { EscalationWire, TaskWire } from "../../ipc/orchestratorBoard";
import type { PictureUpload } from "../../ipc/orchestrator";
import { draftKey, draftOf, type BoardDraftFor } from "../../model/draft";
import { draftHere, wordsWritten } from "../draftBook";
import { KIND_CARDS } from "../../model/escalationKinds";
import { picturesUnread } from "../../model/escalations";
import {
  withoutPictureReference,
  withPictureReferences,
} from "../../model/escalationVisuals";
import type { VoiceApi } from "../../ipc/voice";
import { MessageBox } from "../conversation/MessageBox";
import { pressFocusesField } from "../conversation/fieldClick";
import { failureWords } from "../failure";
import { useModel } from "../model/documentModel";
import { CredentialQuestionForm } from "../conversation/CredentialQuestionCard";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { useBoardDraft, useBoardDrafts } from "./boardDrafts";
import { memory, type AnswerGone } from "./orchestratorMemory";
import type { SpecialAction } from "./OrchestratorReport";
import { ThreadActions } from "./orchestratorRichText";
import { QuickReplies, quickReplyCount } from "./QuickReplies";
import { Answers } from "../components/shell/Answers";
import { uploadOf, usePictures } from "./messagePictures";
import { keptClear } from "../toasts/clearPlaces";

/**
 * What became of the question an unsent answer is written to, said in its
 * composer: the words stay, to copy or keep.
 */
function goneWords(question: EscalationWire, gone: AnswerGone): string {
  const name = escalationRef(question.id);
  switch (gone) {
    case "held":
      return `${name} はいま保留中です（このタスクでより優先するものが上がりました）。書きかけの回答は残してあり、${name} がまた表示されたら送れます。`;
    case "answered":
      return `${name} はほかで回答されました。この回答は送られていません。`;
    case "withdrawn":
      return `${name} は取り下げられました。この回答は送られていません。`;
  }
}

/**
 * The one composer of a task: the conversation's box, its send routed by
 * the task's state.
 *
 * - `question` given (the task asks the person): the answer to it — free
 *   Markdown, with the question's options as quick replies, and pictures.
 *   Written words or attached pictures, then an option pressed: both go —
 *   the option's effect, and the words and pictures as its supplement for
 *   the leader.
 * - else: the instruction about `task`, to whoever main says receives it
 *   (`TaskWire.instructTo`) — a decision of the person's with no question
 *   asked, logged as one (`docs/orchestrator.md`, "The person's words").
 *   A trouble's special actions (`troubleActions`) are its quick replies,
 *   each run in main by rule.
 *
 * Each keeps its own unsent words and pictures (`draftBook.ts`), so
 * whoever draws it keys it by which it is.
 */
export function TaskComposer(props: TaskComposerProps) {
  const drafts = useBoardDrafts();
  const credential = useCredentialQuestion(props.question);
  if (credential !== undefined)
    return <CredentialAnswer question={credential} />;
  return drafts ? <ComposerOfTask {...props} /> : null;
}

/** The question about a secret an escalation was raised on, while it stands. */
function useCredentialQuestion(
  escalation: EscalationWire | undefined,
): CredentialQuestionWire | undefined {
  const agent = escalation?.agentId;
  const id = escalation?.credentialQuestion;
  return useModel(["snapshot"], ({ snapshot }) =>
    id === undefined
      ? undefined
      : snapshot?.workspaces
          .flatMap((workspace) => workspace.agents)
          .find((one) => one.id === agent)
          ?.credentialQuestions?.find((one) => one.id === id),
  );
}

/**
 * A question of DevHub's about a secret, answered on its task as on the card
 * in the member's conversation: the same question by the same call, so what
 * is typed goes to main with the answer and never into the escalation, whose
 * answer is kept and read by the leader. Answered, both are gone.
 */
function CredentialAnswer({
  question,
}: {
  readonly question: CredentialQuestionWire;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  return (
    <div className="orchestrator-composer" ref={keptClear}>
      <CredentialQuestionForm
        key={question.id}
        question={question}
        answer={(id, answer) =>
          shellBridge().answerCredentialQuestion(id, answer)
        }
        reportFailure={reportFailure}
      />
    </div>
  );
}

type TaskComposerProps = {
  /**
   * The task's Workspace on this Mac (`taskLinkTarget`): where files
   * dropped on the box are copied when the person chooses so. None:
   * that choice says why it cannot be made.
   */
  readonly workspaceId?: string;
  /** Its field has the keys of what it is drawn in (`data-focus-home`). */
  readonly home?: true;
} & (
  | {
      readonly question: EscalationWire;
      /** The task's extensions' entries (`taskEntryButtons`), in the row of its quick replies. */
      readonly entries?: readonly ReactElement[];
      /**
       * Why the question cannot take the answer now (`answerSubject`):
       * the words stay, and the composer says so; undefined, it can.
       */
      readonly gone?: AnswerGone;
      /** The answer was sent (at the click, not its round trip): its task's id. */
      readonly onAnswered?: (taskId: TaskId) => void;
      /**
       * The person sent, discarded or put aside the answer: what the
       * task's composer answers may move (`answerSubject`).
       */
      readonly onSettled?: () => void;
    }
  | {
      readonly question?: undefined;
      readonly task: TaskWire;
      readonly actions?: readonly SpecialAction[];
      /** The task's extensions' entries (`taskEntryButtons`), in the row of its quick replies. */
      readonly entries?: readonly ReactElement[];
    }
);

function ComposerOfTask(props: TaskComposerProps) {
  const question = props.question;
  const task = props.question === undefined ? props.task : undefined;
  const actions = props.question === undefined ? (props.actions ?? []) : [];
  const entries = props.entries ?? [];
  const onAnswered =
    props.question === undefined ? undefined : props.onAnswered;
  const gone = props.question === undefined ? undefined : props.gone;
  const onSettled = props.question === undefined ? undefined : props.onSettled;
  const reportFailure = useAgentsPart("reportFailure");
  const voice = useMemo(() => shellBridge().voice as VoiceApi | undefined, []);
  // Main keeps the unsent words over a restart, and the page's book has them
  // for the pane's return (`draftBook.ts`).
  const draft: BoardDraftFor =
    props.question === undefined
      ? { kind: "instruction", task: props.task.id }
      : {
          kind: "escalation",
          escalation: props.question.id,
          task: props.question.taskId,
        };
  const [text, setText] = useState(() => draftHere(draft).words);
  const troubles = (task?.troubles ?? []).map((one) => one.id);
  const [sentTo, setSentTo] = useState(() =>
    task === undefined ? undefined : memory.instructed.get(task.id),
  );
  // It went about what stood then: under a trouble raised since it would
  // read as that one's answer.
  const sent = sentTo !== undefined && troubles.every((id) => sentTo.has(id));
  const setSent = (value: boolean) => {
    if (task === undefined) return;
    const to = value ? new Set(troubles) : undefined;
    if (to === undefined) memory.instructed.delete(task.id);
    else memory.instructed.set(task.id, to);
    setSentTo(to);
  };
  const asks = question !== undefined;
  const { over, flush } = useBoardDraft(draft, text, setText);
  const pictures = usePictures(draft);
  const [sending, setSending] = useState(false);
  // The answer is what the task's composer is about while it has words or
  // pictures (`answerSubject`), until the person sends it or lets it go: one
  // put aside is not, until it is written to again. The question is kept as it
  // is now: held, it is not on the board.
  const written = text !== "" || pictures.images.length > 0;
  useEffect(() => {
    if (question === undefined || !written) return;
    memory.questions.set(question.id, question);
    memory.parked.delete(question.id);
  }, [question, written, text]);
  /** The answer let go by the person: the composer answers what stands. */
  const discard = () => {
    if (question === undefined) return;
    over();
    for (const image of pictures.images) pictures.remove(image);
    setText("");
    onSettled?.();
  };
  /** Put aside while its question is held: kept for when it stands again. */
  const park = () => {
    if (question === undefined) return;
    memory.parked.add(question.id);
    onSettled?.();
  };
  // Why the last send did not go; the words stay, and so does the view.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement | null>(null);
  // A question its buttons alone answer has no field, only why.
  const buttonsOnly =
    question === undefined ? undefined : KIND_CARDS[question.kind].buttonsOnly;
  const canSend = asks
    ? text.trim() !== "" && !sending && gone === undefined
    : (text.trim() !== "" || pictures.images.length > 0) && !sending;
  const send = (words: string, choice?: string) => {
    if (sending || gone !== undefined) return;
    if (asks ? words.trim() === "" : !canSend) return;
    setSending(true);
    setFailed(undefined);
    setSent(false);
    const going = pictures.pictures;
    let uploads: readonly PictureUpload[];
    try {
      uploads = going.map((one) => uploadOf(one.image));
    } catch (error: unknown) {
      setSending(false);
      setFailed(failureWords(error));
      return;
    }
    // It goes at the click: the words are no longer what the composer is about
    // (the board shows its question answered, and that is not news), nor left
    // unsent by a task that ends with them. A send that fails puts them back,
    // in the book directly: the field may be gone by then.
    const key = draftKey(draft);
    pictures.going();
    // Main has the words as they go, and ends the draft with them
    // (`Drafts.carried`).
    flush();
    wordsWritten(key, "");
    const asked =
      props.question !== undefined
        ? shellBridge().answerEscalation(
            props.question.id,
            words,
            choice,
            uploads,
          )
        : shellBridge().sendOrchestratorInstruction(
            props.task.id,
            words.trim(),
            uploads,
          );
    void asked
      .then(
        () => {
          // Another may have been begun in a composer opened since.
          if (draftHere(draft).words === "") over();
          setText((now) => (now === text ? "" : now));
          setSent(true);
          pictures.sent(going);
        },
        (error: unknown) => {
          // Said where the person is now, and here: the words and
          // pictures are kept.
          const now = draftHere(draft).words;
          if (!now.includes(text)) wordsWritten(key, draftOf([text, now]));
          pictures.back(going);
          setFailed(failureWords(error));
          reportFailure(error);
        },
      )
      .finally(() => {
        setSending(false);
      });
    // An answer's click takes effect at once: main shows it answered and
    // its task 確認中 before anything slow (`Answers.give`),
    // so the page moves on now, never waiting on the round trip.
    if (question !== undefined) onAnswered?.(question.taskId);
  };
  const name =
    props.question === undefined
      ? taskMark(props.task.id)
      : escalationRef(props.question.id);
  const choices = quickReplyCount(question, actions);
  return (
    <div
      className="orchestrator-composer conversation-composer"
      ref={keptClear}
      // The frame's padding and the gaps around the quick replies are the
      // field's: a press there writes, one on a quick reply or Send does not.
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      <QuickReplies
        question={question}
        actions={actions}
        entries={entries}
        held={sending || gone !== undefined}
        refusal={(option) =>
          question === undefined
            ? undefined
            : picturesUnread(
                question.kind,
                { option, markdown: text },
                pictures.images.map((one) => one.label),
              )
        }
        onOption={(option) => {
          send(text.trim() === "" ? option : text, option);
        }}
        onProblem={setFailed}
      />
      {question === undefined || gone === undefined ? null : (
        <div className="orchestrator-composer-gone" role="status">
          <p>{goneWords(question, gone)}</p>
          <div className="orchestrator-composer-gone-actions">
            {gone === "held" ? (
              <button
                type="button"
                className="mac-button"
                data-size="small"
                onClick={park}
              >
                あとで続ける
              </button>
            ) : null}
            <button
              type="button"
              className="mac-button"
              data-size="small"
              onClick={discard}
            >
              書きかけの回答を破棄
            </button>
          </div>
        </div>
      )}
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          送信できませんでした: {failed}
        </p>
      )}
      {pictures.problem === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          {pictures.problem}
        </p>
      )}
      {sent ? (
        <p className="orchestrator-instruction-sent" role="status">
          送信しました
        </p>
      ) : null}
      {buttonsOnly !== undefined ? (
        <p className="orchestrator-composer-note">{buttonsOnly}</p>
      ) : (
        <ThreadActions>
          <MessageBox
            field={input}
            text={text}
            setText={(value) => {
              setSent(false);
              setText(value);
            }}
            pictures={{
              images: pictures.images,
              notKept: pictures.notKept,
              attach: (files) => {
                // Each picture placed in the words, where the person can move
                // it and say what it shows: main sends none the words do not
                // place (`checkPlacedPictures`).
                pictures.attach(files, (names) => {
                  setSent(false);
                  setText((current) => withPictureReferences(current, names));
                });
              },
              remove: (image) => {
                pictures.remove(image);
                setText((current) =>
                  withoutPictureReference(current, image.label),
                );
                // The Remove pressed is gone: the keys go back to the field.
                input.current?.focus();
              },
            }}
            label={asks ? `${name} への回答` : `${name} についての指示`}
            placeholder={
              asks
                ? choices > 0
                  ? "上から選ぶか、回答を入力…"
                  : "回答を入力…"
                : `${choices > 0 ? "上から選ぶか、" : ""}${name} の${task?.instructTo === "leader" ? "リーダー" : "メンバー"}に指示`
            }
            sendLabel={
              asks ? `${name} に回答を送信` : `${name} についての指示を送信`
            }
            canSend={canSend}
            busy={sending}
            onSend={() => {
              send(text);
            }}
            voice={voice}
            reportFailure={reportFailure}
            {...(props.home === undefined
              ? {}
              : { fieldProps: { "data-focus-home": "" } })}
            {...(props.workspaceId === undefined
              ? {}
              : { workspaceId: props.workspaceId })}
          />
        </ThreadActions>
      )}
    </div>
  );
}

/**
 * The task popover's foot: the one composer, at the popover's bottom.
 * A question pending: its answer; none, the instruction (a done task
 * takes none: nothing goes to it).
 */
export function PopoverFoot({
  task,
  question,
  gone,
  actions,
  entries,
  onAnswered,
  onSettled,
  workspaceId,
}: {
  readonly task: TaskWire;
  /** The task's Workspace on this Mac: where dropped files are copied (`TaskComposer`). */
  readonly workspaceId?: string;
  readonly question: EscalationWire | undefined;
  /** Why `question` cannot take the answer now (`answerSubject`). */
  readonly gone?: AnswerGone;
  /** The person sent, discarded or put aside the answer. */
  readonly onSettled?: () => void;
  /** The trouble the popover is about: its special actions, as quick replies. */
  readonly actions?: readonly SpecialAction[];
  /** The task's extensions' entries (`taskEntryButtons`), beside its quick replies. */
  readonly entries?: readonly ReactElement[];
  readonly onAnswered: (taskId: TaskId) => void;
}) {
  // A done task takes no words: its entries are the row alone.
  if (question === undefined && task.done !== undefined)
    return entries === undefined || entries.length === 0 ? null : (
      <div className="orchestrator-popover-foot">
        <Answers
          className="orchestrator-options"
          by={{ contribution: entries }}
        />
      </div>
    );
  return (
    <div className="orchestrator-popover-foot">
      {question !== undefined ? (
        <TaskComposer
          key={`answer ${String(question.id)}`}
          home
          question={question}
          {...(workspaceId === undefined ? {} : { workspaceId })}
          {...(entries === undefined ? {} : { entries })}
          {...(gone === undefined ? {} : { gone })}
          onAnswered={onAnswered}
          {...(onSettled === undefined ? {} : { onSettled })}
        />
      ) : (
        <TaskComposer
          key="instruct"
          home
          task={task}
          {...(workspaceId === undefined ? {} : { workspaceId })}
          {...(actions === undefined ? {} : { actions })}
          {...(entries === undefined ? {} : { entries })}
        />
      )}
    </div>
  );
}
