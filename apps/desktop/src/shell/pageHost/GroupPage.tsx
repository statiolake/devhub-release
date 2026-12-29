/**
 * A Workspace's group chat (`docs/group-chat.md`): its GUI agents and the
 * person in one conversation, a page of the Workspace's layout tree
 * (`GroupChatPage`, `main/pane/groupPages.ts`). Every fact is main's
 * (`GroupWire`, read on the Workspace's port), every act a `GroupAction`.
 *
 * It is drawn with the conversation's parts (`conversation-surface`): its
 * scroll and rows, its activity line, its dock and the one message box.
 *
 * - **The members**: handles (double-click renames), each with its status
 *   mark, removed with ×; the Workspace's other agents join from the menu
 *   (one that cannot says why).
 * - **The log**: the person's messages as their bubble, the addressees in
 *   answering order over it; each 発言 as an answer, under who said it (a
 *   link to the agent's pane) and the 指名 it made; DevHub's notes as
 *   notices. Nothing said yet is the empty state: what the group is for and
 *   how to begin.
 * - **The floor**: who answers now and who is due, as the conversation's
 *   activity line at the log's end; a member at work on its own keeps it
 *   (順番待ち), and the person may skip it.
 * - **Held 指名**: 続ける（+N） and 打ち切る, over the composer.
 * - **The input**: the message box. `@` completes a handle; its toolbar
 *   leads with the addressees in their answering order (`@全員`: everyone in a
 *   random order), that nobody is mentioned and so nobody answers, or a
 *   mention of no member, and the budget of turns by 指名
 *   a round starts with. What is typed and not sent is the group's draft, as
 *   an Agent's composer has one (`useGroupField`).
 */

import { IconButton } from "../components/IconButton";
import { numberTyped } from "../../model/numberTyped";
import { isWhole } from "../../model/wholeNumber";
import { useVoiceHere } from "../conversation/FieldDictation";
import type { WorkspaceId } from "../../model/ids";
import { HELD_WORD } from "../../model/taskState";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PageHostBridge } from "../../ipc/contract";
import type { GroupAction, GroupWire } from "../../ipc/group";
import { cameBack, draftOf, type CaretText } from "../../model/draft";
import {
  mentionBeingTyped,
  mentionsIn,
  type GroupEntry,
  handleOf,
  GROUP_IS_EMPTY,
} from "../../model/group";
import { bestFirst, matching } from "../../model/picker";
import { completed } from "../conversation/commandCompletion";
import { draftPlaceOf, useKeptDraft } from "../draftReport";
import { entersBy } from "../components/shell/entersBy";
import { leavesBy } from "../components/shell/leavesBy";
import { raise } from "../failure";
import { shellBridge } from "../window/bridge";
import { fieldDone, homeShown } from "../window/keyboard";
import { OptionList, useOffers } from "../components/OptionList";
import { walks } from "../components/ListRow";
import { CloseIcon } from "../conversation/icons";
import { ActivityMark } from "../conversation/ActivityLine";
import {
  FollowedTranscript,
  type TranscriptEnd,
} from "../conversation/FollowedTranscript";
import { Notice } from "../conversation/Notice";
import { MessageBox } from "../conversation/MessageBox";
import { PersonBubble } from "../conversation/UserView";
import { remarkUrls } from "../conversation/remarkUrls";
import { AnswerRow } from "../components/shell/Answers";
import { StatusMark, agentStatus } from "../components/StatusMark";
import { agentStatusWord } from "../../model/agentStatus";
import { Empty, Waiting } from "../components/shell/SurfaceState";
import { usePageDrop } from "../pageDrops/registry";
import { groupDrop } from "../pageDrops/groupDrop";
import { usePageHost } from "./pageHostBridge";
import { keptClear } from "../toasts/clearPlaces";
import { EVERYONE_HANDLE } from "../../model/injectedTexts";

const ADD_MEMBER_LABEL = "メンバーを追加";

const REMARK = [remarkGfm, remarkUrls];

const raised = (error: unknown): void => {
  raise(shellBridge(), error);
};

const NOTHING: CaretText = { text: "", caret: 0 };

/** The group's field, whether or not it is drawn. */
interface GroupField {
  readonly written: CaretText;
  readonly write: (next: CaretText) => void;
  /** Send what is written: the field is empty at once, and what is refused comes back. */
  readonly send: () => void;
  /** Tell main the draft now. */
  readonly flush: () => void;
}

/**
 * What the person is writing to the group. The field is drawn only while the page is on screen, so its words
 * are held here, for as long as the page is placed, and main keeps them
 * beyond that (`useKeptDraft`). A message on its way is part of the draft
 * until main has it.
 */
function useGroupField(
  bridge: PageHostBridge,
  workspaceId: WorkspaceId,
  group: GroupWire | undefined,
): GroupField {
  const [written, setWritten] = useState(NOTHING);
  const [going, setGoing] = useState<readonly CaretText[]>([]);
  // A group taken back whole (「取り消す」) is as it was before it was made,
  // and its draft is gone, here as in main.
  const made =
    group !== undefined && (group.members.length > 0 || group.log.length > 0);
  const [was, setWas] = useState(made);
  if (made !== was) {
    setWas(made);
    if (!made) setWritten(NOTHING);
  }
  const place = useMemo(
    () => draftPlaceOf({ kind: "group", workspaceId }),
    [workspaceId],
  );
  const { flush, flushNext } = useKeptDraft(
    place,
    draftOf([...going.map((one) => one.text), written.text]),
    (kept, instead) => {
      setWritten((now) =>
        instead || now.text === ""
          ? { text: kept, caret: kept.length }
          : cameBack(kept, now.text, now.caret),
      );
    },
    raised,
  );
  const send = () => {
    const one = written;
    flushNext();
    setGoing((all) => [...all, one]);
    setWritten(NOTHING);
    const settled = () => setGoing((all) => all.filter((each) => each !== one));
    bridge.groupAct({ kind: "send", text: one.text }).then(
      settled,
      // Ahead of what was typed since, the caret where it was.
      (error: unknown) => {
        settled();
        setWritten((now) => {
          if (now.text.trim() === "") return one;
          return cameBack(one.text, now.text, now.caret);
        });
        raised(error);
      },
    );
  };
  return { written, write: setWritten, send, flush };
}

/**
 * The group chat at its place in the Workspace's tree: read on the
 * Workspace's port while placed, drawn while its place is on screen, and
 * what came read once it is.
 */
export function GroupChatPage({
  workspaceId,
  visible,
}: {
  readonly workspaceId: WorkspaceId;
  readonly visible: boolean;
}) {
  const { bridge } = usePageHost();
  // An Agent dragged onto it joins (`pageDrops/groupDrop.ts`).
  usePageDrop({ page: groupDrop(workspaceId, undefined) });
  const [group, setGroup] = useState<GroupWire | undefined>(undefined);
  useEffect(() => bridge.onGroup(setGroup), [bridge]);
  const act = useCallback(
    (action: GroupAction) => {
      void bridge.groupAct(action).catch(raised);
    },
    [bridge],
  );
  const field = useGroupField(bridge, workspaceId, group);
  const unreadShown = visible && group?.unread === true;
  useEffect(() => {
    if (unreadShown) act({ kind: "read" });
  }, [unreadShown, act]);
  if (!visible) return null;
  return <GroupPage group={group} act={act} field={field} />;
}

/** A part of the page: the group it draws, and what a press in it does. */
interface GroupPartProps {
  readonly group: GroupWire;
  readonly act: (action: GroupAction) => void;
}

export function GroupPage({
  group,
  act,
  field,
}: Pick<GroupPartProps, "act"> & {
  readonly group: GroupWire | undefined;
  readonly field: GroupField;
}) {
  const end = useRef<TranscriptEnd>(null);
  if (group === undefined) return <Waiting label="グループを読み込み中…" />;
  return (
    // The conversation's surface: its scroll, its rows, its dock and the one
    // message box, under the group's own bar of members.
    <section className="conversation-surface group" aria-label="グループ">
      <Members group={group} act={act} />
      <div className="conversation-main">
        <Log group={group} act={act} end={end} />
        <div className="conversation-dock" ref={keptClear}>
          <Held group={group} act={act} />
          <Input
            group={group}
            act={act}
            field={field}
            onSend={() => end.current?.jump()}
          />
        </div>
      </div>
    </section>
  );
}

// Not drawn again for a key typed in the field.
const Members = memo(function Members({ group, act }: GroupPartProps) {
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  /** The field's handle taken, once: Enter also takes the keyboard from it. */
  const rename = (
    member: GroupWire["members"][number],
    field: HTMLInputElement,
  ) => {
    const handle = field.value.trim();
    field.value = member.handle;
    setRenaming(undefined);
    if (handle !== "" && handle !== member.handle)
      act({ kind: "rename", agentId: member.agentId, handle });
  };
  if (group.members.length === 0 && group.others.length === 0) return null;
  return (
    <div className="group-members" aria-label="メンバー">
      {group.members.map((member) =>
        renaming === member.agentId ? (
          <input
            key={member.agentId}
            className="mac-field group-rename"
            aria-label={`${member.handle} のハンドル`}
            defaultValue={member.handle}
            autoFocus
            // What is typed is the handle once the field is left, as a field
            // of the settings is; Escape puts the member's own back.
            onBlur={(event) => {
              rename(member, event.currentTarget);
            }}
            onKeyDown={(event) => {
              if (leavesBy(event)) event.currentTarget.value = member.handle;
              else if (!entersBy(event)) return;
              rename(member, event.currentTarget);
              fieldDone(event.currentTarget);
            }}
          />
        ) : (
          <span
            key={member.agentId}
            className="group-member"
            title={`${member.name}（${member.kind}）: ダブルクリックでハンドルを変更`}
            onDoubleClick={() => setRenaming(member.agentId)}
          >
            <StatusMark
              status={agentStatus(member)}
              word={agentStatusWord(member.status)}
            />
            {member.handle}
            <IconButton
              small
              label={`${member.handle} をグループから外す`}
              tip="グループから外す"
              onPress={() => act({ kind: "leave", agentId: member.agentId })}
            >
              <CloseIcon />
            </IconButton>
          </span>
        ),
      )}
      {group.others.length === 0 ? null : (
        <select
          className="mac-popup group-join"
          aria-label={ADD_MEMBER_LABEL}
          value=""
          onChange={(event) => {
            const chosen = event.currentTarget.value;
            const other = group.others.find((one) => one.agentId === chosen);
            if (other !== undefined)
              act({ kind: "join", agentId: other.agentId });
          }}
        >
          <option value="">{`${ADD_MEMBER_LABEL}…`}</option>
          {group.others.map((one) => (
            <option
              key={one.agentId}
              value={one.agentId}
              disabled={one.refusal !== undefined}
              title={one.refusal}
            >
              {one.name}
              {one.refusal === undefined ? "" : "（参加できません）"}
            </option>
          ))}
        </select>
      )}
    </div>
  );
});

/**
 * The log, in the conversation's scroll and with its rows: it follows its end
 * while it is there, and stays where it is read otherwise. Nothing said yet
 * is the one empty state, saying what the group is for and how to begin.
 */
const Log = memo(function Log({
  group,
  act,
  end,
}: GroupPartProps & { readonly end: Ref<TranscriptEnd> }) {
  const floored = group.floor !== undefined || group.queue.length > 0;
  const nothing = group.log.length === 0 && !floored;
  return (
    <FollowedTranscript
      end={end}
      revision={group}
      // Drawn only while it is on screen (`GroupChatPage`): its place is kept.
      hidden={false}
      kept={`group:${group.workspaceId}`}
      log="グループの会話"
      className="group-transcript"
      empty={
        !nothing ? null : group.members.length > 0 ? (
          <Empty
            title="まだ会話はありません"
            message={`下に書き込みます。答えるのは @ で呼んだメンバーだけです（@${EVERYONE_HANDLE} で全員）。`}
          />
        ) : (
          <Empty
            title={GROUP_IS_EMPTY}
            message={`マスターとこのワークスペースのエージェントが、1 つの会話で話す場所です。${
              group.others.length > 0
                ? `「${ADD_MEMBER_LABEL}…」で加えてから、下に書き込みます`
                : `エージェントを始めると、ここに「${ADD_MEMBER_LABEL}…」が出ます`
            }（入れるのは、このワークスペースの GUI エージェントだけです）。`}
          />
        )
      }
    >
      {group.log.map((entry) => (
        <Entry key={entry.n} entry={entry} act={act} />
      ))}
      <Floor group={group} act={act} />
    </FollowedTranscript>
  );
});

/** One row of the log, as the conversation draws its kind. */
function Entry({
  entry,
  act,
}: {
  readonly entry: GroupEntry;
  readonly act: GroupPartProps["act"];
}) {
  switch (entry.kind) {
    case "person":
      return (
        <div
          className="conversation-entry"
          data-kind="user"
          data-entry-id={`group:${String(entry.n)}`}
        >
          <div className="conversation-user">
            <PersonBubble
              origin={{
                note: entry.drawn
                  ? `全員へ（回答順: ${entry.to.join(" → ")}）`
                  : entry.to.length === 0
                    ? "宛先なし（次の番に届く）"
                    : `${entry.to.join("、")} へ`,
              }}
            >
              {entry.text}
            </PersonBubble>
          </div>
        </div>
      );
    case "said":
      return (
        <div
          className="conversation-entry"
          data-kind="assistant"
          data-entry-id={`group:${String(entry.n)}`}
        >
          <div className="conversation-assistant">
            <div className="group-said">
              <button
                type="button"
                className="mac-item-link"
                title="エージェントのペーンでこのターンを見る"
                onClick={() =>
                  act({ kind: "open-agent", agentId: entry.agentId })
                }
              >
                {entry.handle}
              </button>
              {entry.asked.length === 0
                ? null
                : ` → 指名: ${entry.asked.join("、")}`}
            </div>
            {entry.text === "" ? (
              <div className="group-none">最終発言なし</div>
            ) : (
              // The conversation's Markdown look, by the group's own reading
              // of it: a link here opens nothing (it opens in the agent's
              // pane), and no HTML or remote picture is drawn.
              <div className="conversation-markdown">
                <ReactMarkdown
                  remarkPlugins={REMARK}
                  skipHtml
                  components={{ a: PlainLink, img: NoPicture }}
                >
                  {entry.text}
                </ReactMarkdown>
              </div>
            )}
          </div>
        </div>
      );
    case "note":
      return (
        <div
          className="conversation-entry"
          data-kind="notice"
          data-entry-id={`group:${String(entry.n)}`}
        >
          <Notice level="info" text={entry.text} />
        </div>
      );
  }
}

/** A link in a 発言: its words, with where it goes in its title (it opens in the agent's pane). */
function PlainLink({
  href,
  children,
}: {
  readonly href?: string;
  readonly children?: ReactNode;
}) {
  return (
    <span className="group-link" title={href}>
      {children}
    </span>
  );
}

/** A picture in a 発言 is its words: the group's log fetches nothing. */
function NoPicture({ alt }: { readonly alt?: string }) {
  return <span>{alt}</span>;
}

/**
 * Who answers now and who is due, where the conversation says what its turn
 * is doing: the working mark (or the waiting one) and the words, at the
 * log's end.
 */
function Floor({ group, act }: GroupPartProps) {
  const floor = group.floor;
  if (floor === undefined && group.queue.length === 0) return null;
  return (
    <div
      className="conversation-activity group-floor"
      data-phase={floor?.state === "asking" ? "asking" : "working"}
      role="status"
      aria-live="polite"
    >
      {floor === undefined ? null : (
        <ActivityMark waiting={floor.state !== "answering"} />
      )}
      {floor === undefined ? null : (
        <span className="conversation-activity-label">
          {floor.state === "answering"
            ? `${floor.handle} が回答中`
            : floor.state === "busy"
              ? `${floor.handle} は作業中: 順番待ち`
              : floor.state === "asking"
                ? `${floor.handle} がマスターの回答を待っています`
                : `${floor.handle} に送信待ち`}
        </span>
      )}
      {group.queue.length === 0 ? null : (
        <span className="conversation-activity-meta">
          次: {group.queue.join(" → ")}
        </span>
      )}
      {floor?.state === "asking" ? (
        <button
          type="button"
          className="mac-button"
          data-size="small"
          onClick={() => act({ kind: "open-agent", agentId: floor.agentId })}
        >
          ペーンを開く
        </button>
      ) : null}
      {floor?.skippable === true ? (
        <button
          type="button"
          className="mac-button"
          data-size="small"
          onClick={() => act({ kind: "skip" })}
        >
          飛ばす
        </button>
      ) : null}
    </div>
  );
}

/** 指名 held for the person's word: the sentence, and its two answers. */
const Held = memo(function Held({ group, act }: GroupPartProps) {
  if (group.held.length === 0) return null;
  const more = group.budget > 0 ? group.budget : 1;
  return (
    <div className="group-held">
      <StatusMark status="held" word={HELD_WORD} />
      <span className="group-held-words">
        保留中の指名: {group.held.join("、")}
      </span>
      <AnswerRow
        by={{
          cancel: (
            <button
              type="button"
              className="mac-button"
              data-size="small"
              onClick={() => act({ kind: "stop" })}
            >
              打ち切る
            </button>
          ),
          default: (
            <button
              type="button"
              className="mac-button"
              data-size="small"
              onClick={() => act({ kind: "continue", by: more })}
            >
              続ける（+{more}）
            </button>
          ),
        }}
      />
    </div>
  );
});

/**
 * The group's composer: the one message box (`MessageBox`), led by who the
 * words go to and the budget of turns a round starts with. `@` completes a
 * handle in the list the composer's commands are completed in. Its frame has
 * a class of its own (`group-composer`): what reads an Agent's unsent words
 * out of a page (`web/unsent.ts`) must not take these for them.
 */
function Input({
  group,
  act,
  field,
  onSend,
}: GroupPartProps & {
  readonly field: GroupField;
  readonly onSend: () => void;
}) {
  const { text, caret } = field.written;
  const [composing, setComposing] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const voice = useVoiceHere();
  // Drawn again, or its words put in from elsewhere: the caret is in its place.
  useLayoutEffect(() => {
    const own = box.current;
    if (own !== null && own.selectionStart !== caret)
      own.setSelectionRange(caret, caret);
  }, [text, caret]);
  // Where the page's keys go while it can be written in.
  const writable = group.members.length > 0;
  useLayoutEffect(() => {
    if (box.current !== null) homeShown(box.current);
  }, [writable]);
  const members = useMemo(
    () =>
      group.members.map((one) => ({
        agentId: one.agentId,
        handle: one.handle,
        kind: one.kind,
        cursor: 1,
      })),
    [group.members],
  );
  const typing = mentionBeingTyped(text, caret);
  const { agentIds, everyone, unknown } = mentionsIn(text, members);
  const complete = (handle: string) => {
    if (typing === undefined) return;
    field.write(completed(text, typing, `@${handle}`));
  };
  const { offered, highlighted, onKey } = useOffers({
    text,
    offers:
      typing === undefined
        ? []
        : bestFirst(
            matching(
              typing.typed,
              [EVERYONE_HANDLE, ...group.members.map((one) => one.handle)],
              { names: (handle) => [handle] },
            ),
          ).map((one) => one.item),
    composing,
    take: complete,
  });
  const canSend = text.trim() !== "" && writable;
  const send = () => {
    if (!canSend) return;
    onSend();
    field.send();
  };
  // The box sets its text whole (what was typed) or from what it holds
  // (dictated words, a drop): the caret is where the field has it.
  const written = useRef(field.written);
  written.current = field.written;
  const setText = (value: string | ((current: string) => string)) => {
    const next =
      typeof value === "function" ? value(written.current.text) : value;
    const at = box.current?.selectionStart ?? next.length;
    field.write({ text: next, caret: Math.min(at, next.length) });
  };
  const place = (own: HTMLTextAreaElement) => {
    field.write({ text: own.value, caret: own.selectionStart });
  };
  return (
    <div className="conversation-composer group-composer" onBlur={field.flush}>
      {offered.length === 0 ? null : (
        <div
          className="conversation-completions mac mac-float"
          data-over="control"
        >
          <OptionList
            id={listId}
            label="ハンドルの候補"
            options={offered.map((handle) => ({
              id: handle,
              name: `@${handle}`,
            }))}
            highlighted={highlighted}
            onChoose={(index) => complete(offered[index]!)}
          />
        </div>
      )}
      <MessageBox
        field={box}
        text={text}
        setText={setText}
        label="グループへのメッセージ"
        placeholder={
          writable
            ? "グループにメッセージ… @ で呼んだメンバーが答えます"
            : GROUP_IS_EMPTY
        }
        refused={!writable}
        sendLabel="送信"
        canSend={canSend}
        onSend={send}
        onKey={onKey}
        onComposing={setComposing}
        voice={voice}
        reportFailure={raised}
        fieldProps={{
          ...(writable ? { "data-focus-home": "" } : {}),
          ...walks(offered.length > 0 ? listId : undefined, highlighted),
          onChange: place,
          onSelect: (event) => place(event.currentTarget),
        }}
        lead={
          <div className="group-lead">
            <span className="group-to">
              {!writable
                ? null
                : unknown.length > 0
                  ? `メンバーではない宛先: ${unknown.map((one) => `@${one}`).join("、")}`
                  : everyone
                    ? "宛先: 全員（ランダムな順）"
                    : agentIds.length === 0
                      ? "宛先なし: 誰も答えない（@ で呼ぶ）"
                      : `宛先: ${agentIds.map((agentId) => handleOf(group.members, agentId)).join(" → ")}`}
            </span>
            <label className="group-budget">
              議論
              <Budget budget={group.budget} act={act} />
              ターン
            </label>
          </div>
        }
      />
    </div>
  );
}

/**
 * The turns by 指名 a round starts with. What is typed is it once the field is
 * left or Return pressed, as a member's handle: 12 is typed by way of 1, and a
 * field emptied to type in says nothing yet. What is no whole number, and
 * Escape, put back the one there is.
 */
function Budget({
  budget,
  act,
}: Pick<GroupPartProps, "act"> & { readonly budget: number }) {
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const commit = () => {
    if (typed === undefined) return;
    setTyped(undefined);
    const next = numberTyped(typed);
    if (isWhole(next, 0) && next !== budget)
      act({ kind: "budget", budget: next });
  };
  return (
    <input
      type="number"
      className="mac-field"
      min={0}
      step={1}
      value={typed ?? budget}
      aria-label="1 ラウンドに指名で始まるターン数"
      onChange={(event) => setTyped(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (entersBy(event)) commit();
        else if (leavesBy(event)) setTyped(undefined);
      }}
    />
  );
}
