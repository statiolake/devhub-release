/**
 * A Workspace's group chat (`docs/group-chat.md`): its GUI agents and the
 * person in one conversation, a page of the Workspace's layout tree
 * (`GroupChatPage`, `main/pane/groupPages.ts`). Every fact is main's
 * (`GroupWire`, read on the Workspace's port), every act a `GroupAction`.
 *
 * - **The members**: handles (double-click renames), each with its status,
 *   removed with ×; the Workspace's other agents join from the menu (one
 *   that cannot says why).
 * - **The log**: the person's messages with their addressees in answering
 *   order, each 発言 as Markdown with the 指名 it made and a link to the
 *   agent's pane, DevHub's notes.
 * - **The floor**: who answers now and who is due; a member at work on its
 *   own keeps it (順番待ち), and the person may skip it.
 * - **Held 指名**: 続ける (+N) and 打ち切る.
 * - **The input**: `@` completes a handle; under it the addressees in their
 *   answering order (or everyone in a random order), and a mention of no
 *   member; beside it the budget of turns by 指名 a round starts with.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { GroupAction, GroupWire } from "../../ipc/contract";
import { mentionsIn, type GroupEntry } from "../../model/group";
import { toAppError } from "../failure";
import { shellBridge } from "../window/bridge";
import { usePageHost } from "./pageHostBridge";
import { submitKeys, submitsField } from "../../editor/page/personKeymap";

const REMARK = [remarkGfm];

/**
 * The group chat at its place in the Workspace's tree: read on the
 * Workspace's port while placed, drawn while its place is on screen, and
 * what came read once it is.
 */
export function GroupChatPage({ visible }: { readonly visible: boolean }) {
  const { bridge } = usePageHost();
  const [group, setGroup] = useState<GroupWire | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const off = bridge.onGroup((next) => {
      if (live) setGroup(next);
    });
    void bridge
      .getGroup()
      .then((first) => {
        if (live) setGroup((now) => now ?? first);
      })
      .catch((error: unknown) => shellBridge().raiseFailure(toAppError(error)));
    return () => {
      live = false;
      off();
    };
  }, [bridge]);
  const act = useCallback(
    (action: GroupAction) => {
      void bridge
        .groupAct(action)
        .catch((error: unknown) =>
          shellBridge().raiseFailure(toAppError(error)),
        );
    },
    [bridge],
  );
  const unreadShown = visible && group?.unread === true;
  useEffect(() => {
    if (unreadShown) act({ kind: "read" });
  }, [unreadShown, act]);
  if (!visible) return null;
  return <GroupPage group={group} act={act} />;
}

export function GroupPage({
  group,
  act,
}: {
  readonly group: GroupWire | undefined;
  readonly act: (action: GroupAction) => void;
}) {
  if (group === undefined)
    return (
      <div className="side-empty">
        <p>グループを読み込み中…</p>
      </div>
    );
  return (
    <div className="group">
      <Members group={group} act={act} />
      <Log group={group} act={act} />
      <Floor group={group} act={act} />
      <Input group={group} act={act} />
    </div>
  );
}

function Members({
  group,
  act,
}: {
  readonly group: GroupWire;
  readonly act: (action: GroupAction) => void;
}) {
  const [renaming, setRenaming] = useState<string | undefined>(undefined);
  return (
    <div className="group-members" aria-label="メンバー">
      {group.members.map((member) =>
        renaming === member.agentId ? (
          <input
            key={member.agentId}
            className="group-rename"
            aria-label={`${member.handle} のハンドル`}
            defaultValue={member.handle}
            autoFocus
            onBlur={() => setRenaming(undefined)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setRenaming(undefined);
              if (event.key !== "Enter") return;
              const handle = event.currentTarget.value.trim();
              setRenaming(undefined);
              if (handle !== member.handle)
                act({ kind: "rename", agentId: member.agentId, handle });
            }}
          />
        ) : (
          <span
            key={member.agentId}
            className="group-member"
            data-status={member.status}
            title={`${member.name} (${member.kind}) — ダブルクリックでハンドルを変更`}
            onDoubleClick={() => setRenaming(member.agentId)}
          >
            <span className="group-dot" data-status={member.status} />
            {member.handle}
            <button
              type="button"
              className="group-member-remove"
              aria-label={`${member.handle} をグループから外す`}
              title="グループから外す"
              onClick={() => act({ kind: "leave", agentId: member.agentId })}
            >
              ×
            </button>
          </span>
        ),
      )}
      {group.others.length === 0 ? null : (
        <select
          className="group-join"
          aria-label="メンバーを追加"
          value=""
          onChange={(event) => {
            const agentId = event.currentTarget.value;
            if (agentId !== "") act({ kind: "join", agentId });
          }}
        >
          <option value="">メンバーを追加…</option>
          {group.others.map((one) => (
            <option
              key={one.agentId}
              value={one.agentId}
              disabled={one.refusal !== undefined}
              title={one.refusal}
            >
              {one.name}
              {one.refusal === undefined ? "" : " (参加できません)"}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function Log({
  group,
  act,
}: {
  readonly group: GroupWire;
  readonly act: (action: GroupAction) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const last = group.log.length;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [last]);
  return (
    <div className="group-log" role="log" aria-label="グループの会話">
      {group.log.length === 0 ? (
        <p className="group-empty">
          {group.members.length === 0
            ? "メンバーを追加すると、ここで会話できます。"
            : "まだ会話はありません。"}
        </p>
      ) : (
        group.log.map((entry) => (
          <Entry key={entry.n} entry={entry} act={act} />
        ))
      )}
      <div ref={end} />
    </div>
  );
}

function Entry({
  entry,
  act,
}: {
  readonly entry: GroupEntry;
  readonly act: (action: GroupAction) => void;
}) {
  switch (entry.kind) {
    case "person":
      return (
        <div className="group-entry" data-kind="person">
          <div className="group-entry-head">
            マスター →{" "}
            {entry.drawn
              ? `全員 (回答順: ${entry.to.join(" → ")})`
              : entry.to.join(", ")}
          </div>
          <div className="group-entry-text">{entry.text}</div>
        </div>
      );
    case "said":
      return (
        <div className="group-entry" data-kind="said">
          <div className="group-entry-head">
            <button
              type="button"
              className="group-speaker"
              title="エージェントのペーンでこのターンを見る"
              onClick={() =>
                act({ kind: "open-agent", agentId: entry.agentId })
              }
            >
              {entry.handle}
            </button>
            {entry.asked.length === 0
              ? null
              : ` → 指名: ${entry.asked.join(", ")}`}
          </div>
          <div className="group-entry-markdown">
            {entry.text === "" ? (
              <span className="group-none">(最終発言なし)</span>
            ) : (
              <ReactMarkdown
                remarkPlugins={REMARK}
                skipHtml
                components={{ a: PlainLink }}
              >
                {entry.text}
              </ReactMarkdown>
            )}
          </div>
        </div>
      );
    case "note":
      return (
        <div className="group-entry" data-kind="note">
          {entry.text}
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

function Floor({
  group,
  act,
}: {
  readonly group: GroupWire;
  readonly act: (action: GroupAction) => void;
}) {
  const floor = group.floor;
  const more = group.budget > 0 ? group.budget : 1;
  return (
    <>
      {floor === undefined && group.queue.length === 0 ? null : (
        <div className="group-floor" aria-live="polite">
          {floor === undefined ? null : (
            <span>
              {floor.state === "answering"
                ? `${floor.handle} が回答中`
                : floor.state === "busy"
                  ? `${floor.handle} は作業中: 順番待ち`
                  : floor.state === "asking"
                    ? `${floor.handle} がマスターの応答を待っています`
                    : `${floor.handle} に送信待ち`}
            </span>
          )}
          {group.queue.length === 0 ? null : (
            <span className="group-queue">次: {group.queue.join(" → ")}</span>
          )}
          {floor?.state === "asking" ? (
            <button
              type="button"
              onClick={() =>
                act({ kind: "open-agent", agentId: floor.agentId })
              }
            >
              ペーンを開く
            </button>
          ) : null}
          {floor?.skippable === true ? (
            <button type="button" onClick={() => act({ kind: "skip" })}>
              飛ばす
            </button>
          ) : null}
        </div>
      )}
      {group.held.length === 0 ? null : (
        <div className="group-held">
          <span>保留中の指名: {group.held.join(", ")}</span>
          <button
            type="button"
            onClick={() => act({ kind: "continue", by: more })}
          >
            続ける (+{more})
          </button>
          <button type="button" onClick={() => act({ kind: "stop" })}>
            打ち切る
          </button>
        </div>
      )}
    </>
  );
}

/** The `@word` being typed at `caret`, if any: where it starts and what is typed. */
function mentionAt(
  text: string,
  caret: number,
): { readonly start: number; readonly typed: string } | undefined {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(text.slice(0, caret));
  if (match === null) return undefined;
  return { start: caret - match[1]!.length - 1, typed: match[1]! };
}

function Input({
  group,
  act,
}: {
  readonly group: GroupWire;
  readonly act: (action: GroupAction) => void;
}) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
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
  const typing = mentionAt(text, caret);
  const offers =
    typing === undefined
      ? []
      : group.members.filter((one) => one.handle.startsWith(typing.typed));
  const { agentIds, unknown } = mentionsIn(text, members);
  const handleOf = (agentId: string) =>
    group.members.find((one) => one.agentId === agentId)?.handle ?? agentId;
  const complete = (handle: string) => {
    if (typing === undefined) return;
    const next = `${text.slice(0, typing.start)}@${handle} ${text.slice(caret)}`;
    const at = typing.start + handle.length + 2;
    setText(next);
    setCaret(at);
    setPick(0);
    requestAnimationFrame(() => box.current?.setSelectionRange(at, at));
  };
  const send = () => {
    if (text.trim() === "" || group.members.length === 0) return;
    act({ kind: "send", text });
    // Main refuses a mention of no member (the log and a notice say so):
    // the words stay here to be put right.
    if (unknown.length > 0) return;
    setText("");
    setCaret(0);
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (submitsField(event.nativeEvent)) {
      event.preventDefault();
      send();
      return;
    }
    if (offers.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const by = event.key === "ArrowDown" ? 1 : offers.length - 1;
        setPick((pick + by) % offers.length);
        return;
      }
      const plain =
        !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
      if ((event.key === "Tab" || event.key === "Enter") && plain) {
        event.preventDefault();
        complete(offers[Math.min(pick, offers.length - 1)]!.handle);
        return;
      }
    }
  };
  return (
    <div className="group-input">
      {offers.length === 0 ? null : (
        <ul className="group-offers" role="listbox" aria-label="ハンドルの候補">
          {offers.map((one, index) => (
            <li
              key={one.agentId}
              role="option"
              aria-selected={index === Math.min(pick, offers.length - 1)}
              onMouseDown={(event) => {
                event.preventDefault();
                complete(one.handle);
              }}
            >
              @{one.handle}
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={box}
        className="group-text"
        aria-label="グループへのメッセージ"
        placeholder={
          group.members.length === 0
            ? "メンバーがいません"
            : `@ でメンバーを指定 (なければ全員)。${submitKeys()} で送信`
        }
        disabled={group.members.length === 0}
        value={text}
        rows={3}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setCaret(event.currentTarget.selectionStart);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={onKey}
      />
      <div className="group-input-foot">
        <span className="group-to">
          {group.members.length === 0
            ? null
            : unknown.length > 0
              ? `メンバーではない宛先: ${unknown.map((one) => `@${one}`).join(", ")}`
              : agentIds.length === 0
                ? "宛先: 全員 (ランダムな順)"
                : `宛先: ${agentIds.map(handleOf).join(" → ")}`}
        </span>
        <label className="group-budget">
          議論:
          <input
            type="number"
            min={0}
            step={1}
            value={group.budget}
            aria-label="1 ラウンドに指名で始まるターン数"
            onChange={(event) => {
              const budget = Number(event.currentTarget.value);
              if (Number.isInteger(budget) && budget >= 0)
                act({ kind: "budget", budget });
            }}
          />
          ターン
        </label>
        <button
          type="button"
          className="group-send"
          disabled={text.trim() === "" || group.members.length === 0}
          onClick={send}
        >
          送信
        </button>
      </div>
    </div>
  );
}
