/** The person's comments on a page, under its toolbar. */

import { IconButton } from "../components/IconButton";
import { answerKey } from "../components/shell/answerKey";
import { leavesBy } from "../components/shell/leavesBy";
import { CHOOSE_COMMENTS_TO, NO_COMMENTS_TO } from "../../ipc/pageHost";
import { withKeys } from "../../model/keyNotation";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BrowserCommentsWire,
  BrowserCommentWire,
} from "../../ipc/pageHost";
import { nameWithKeys } from "../../model/keybindings";
import { useDraftReport } from "../draftReport";
import { useKeysByLine } from "../model/keysByLine";
import { submitKeys } from "../../editor/page/personKeymap";
import type { BrowserCommandId } from "../../model/browserCommands";
import { Cross, Give, Pick } from "./browserIcons";
import { pageName } from "../../model/browserStates";
import type { BrowserPaneProps } from "./BrowserPage";
import { STOP_PICKING } from "./BrowserToolbar";

const COMMENT_AS_CHOSEN = "コメントは選んだときの内容で送信できます。";

/**
 * What a comment with no pin on the page in front says of itself, and the
 * whole of it on hover.
 */
function commentWhere(
  item: BrowserCommentWire,
): { readonly label: string; readonly why: string } | undefined {
  switch (item.where) {
    case "here":
      return undefined;
    case "elsewhere": {
      const label = `場所: ${pageName(item)}`;
      return { label, why: label };
    }
    case "gone":
      return {
        label: "現在はページ上にない",
        why: `選んだあとにページが変わり、この要素は見つかりません。${COMMENT_AS_CHOSEN}`,
      };
    case "undrawn":
      return {
        label: "現在は描かれていない",
        why: "要素はページにありますが、非表示などで描かれていないので、印を付ける場所がありません。",
      };
    case "unreachable":
      return {
        label: "枠の中が見えない",
        why: `この要素があった枠（iframe）は、今は別のサイトのページか sandbox の付いたページを表示しています。DevHub からは中が見えないので、要素を探せません。${COMMENT_AS_CHOSEN}`,
      };
  }
}

function CommentWhere({ item }: { readonly item: BrowserCommentWire }) {
  const where = commentWhere(item);
  return where === undefined ? null : (
    <span
      className="browser-comment-where"
      data-where={item.where}
      title={where.why}
    >
      {where.label}
    </span>
  );
}

/** One comment's words, told to main as any field's are. */
function CommentField({
  item,
  words,
  write,
  act,
  send,
}: {
  readonly item: BrowserCommentWire;
  readonly words: string;
  readonly write: (text: string) => void;
  readonly act: BrowserPaneProps["act"];
  /** Send them all; absent: there is nobody to send them to. */
  readonly send: (() => void) | undefined;
}) {
  const [known] = useState(item.comment);
  const { id } = item;
  const save = useCallback(
    (text: string) => {
      act({ kind: "comment-edit", id, text });
      return Promise.resolve();
    },
    [act, id],
  );
  // `act` says its own failures.
  const { flush } = useDraftReport(
    { kind: "field", name: `comment ${String(id)}` },
    words,
    known,
    save,
    nothing,
  );
  return (
    <textarea
      className="mac-field browser-comment-field"
      rows={2}
      aria-label={`コメント ${String(item.n)}`}
      placeholder="ここをどう変える？"
      value={words}
      onChange={(event) => write(event.target.value)}
      onBlur={flush}
      onKeyDown={(event) => {
        const answers = answerKey(event.nativeEvent, event.currentTarget);
        if (answers === undefined || send === undefined) return;
        event.preventDefault();
        if (answers === "answer") send();
      }}
    />
  );
}

const nothing = () => undefined;

/**
 * The person's comments on elements of the pages, under the toolbar
 * (`docs/browser.md`, "Comments on a page"): what picking says, each comment
 * numbered as its pin over the page with the element it is on and the
 * person's words, and Send. Main keeps the words with the comment as they are
 * written (`useDraftReport`). Esc stops picking;
 * `field:submit` in a field sends.
 */
export function Comments({
  comments,
  act,
  run,
}: {
  readonly comments: BrowserCommentsWire;
  readonly act: BrowserPaneProps["act"];
  readonly run: (command: BrowserCommandId) => void;
}) {
  const keys = useKeysByLine();
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const list = useRef<HTMLOListElement>(null);
  const count = useRef(comments.items.length);
  // A new pick: the keys go to its words.
  useEffect(() => {
    const before = count.current;
    count.current = comments.items.length;
    if (comments.items.length <= before) return;
    list.current
      ?.querySelector<HTMLTextAreaElement>("li:last-child textarea")
      ?.focus();
  }, [comments.items.length]);
  const words = (id: string, comment: string) => drafts[id] ?? comment;
  // What was sent stays here too: a comment that could not be delivered is
  // listed again.
  const send = () => {
    act({
      kind: "comment-send",
      texts: comments.items.map((item) => ({
        id: item.id,
        text: words(item.id, item.comment),
      })),
    });
  };
  const items = comments.items;
  return (
    <section
      className="browser-comments"
      aria-label="ページへのコメント"
      onKeyDown={(event) => {
        // The drawer's own Esc while picking, as a picker's: picking stops
        // (`browser_stop`, what `Esc` over the page runs).
        if (comments.picking && leavesBy(event)) run("browser_stop");
      }}
    >
      {comments.picking ? (
        <div className="browser-comments-picking" role="status">
          <Pick />
          {comments.for === undefined ? (
            <span>
              ページの要素をクリックしてコメント。続けてクリックすると複数にコメントできます。
            </span>
          ) : (
            <span>
              {comments.for} に渡す要素をページでクリック:
              その要素が渡り、そこでコメントします。
            </span>
          )}
          <button
            type="button"
            className="mac-button"
            title={nameWithKeys(
              comments.for === undefined ? STOP_PICKING : "キャンセル",
              ["browser_stop"],
              keys,
            )}
            onClick={() => run("browser_stop")}
          >
            {comments.for === undefined ? "完了" : "キャンセル"}
          </button>
        </div>
      ) : null}
      {comments.note === undefined ? null : (
        <div
          className="browser-comments-note"
          data-tone={comments.note.tone}
          role={comments.note.tone === "error" ? "alert" : "status"}
        >
          {comments.note.text}
        </div>
      )}
      {items.length === 0 ? null : (
        <>
          <ol className="browser-comments-list" ref={list}>
            {items.map((item) => (
              <li
                key={item.id}
                className="browser-comment"
                data-where={item.where}
              >
                <span className="browser-comment-pin" aria-hidden="true">
                  {item.n}
                </span>
                <div className="browser-comment-body">
                  <div
                    className="browser-comment-element"
                    title={`${item.selector}\n${item.url}`}
                  >
                    <code>&lt;{item.tag}&gt;</code>
                    <span className="browser-comment-text">
                      {item.text === "" ? item.selector : item.text}
                    </span>
                    <CommentWhere item={item} />
                  </div>
                  <CommentField
                    item={item}
                    words={words(item.id, item.comment)}
                    write={(text) =>
                      setDrafts((now) => ({ ...now, [item.id]: text }))
                    }
                    act={act}
                    send={comments.to === undefined ? undefined : send}
                  />
                </div>
                <IconButton
                  small
                  className="browser-comment-remove"
                  label={`コメント ${String(item.n)} を削除`}
                  tip="このコメントを削除"
                  onPress={() => act({ kind: "comment-remove", id: item.id })}
                >
                  <Cross />
                </IconButton>
              </li>
            ))}
          </ol>
          <div className="browser-comments-actions">
            <span className="browser-comments-to">
              {comments.to === undefined
                ? `${NO_COMMENTS_TO}${CHOOSE_COMMENTS_TO}`
                : `${String(items.length)} 件を ${comments.to} へ`}
            </span>
            <button
              type="button"
              className="mac-button"
              data-kind="primary"
              disabled={comments.to === undefined}
              title={withKeys(
                `${comments.to ?? "エージェント"} に送信`,
                submitKeys(),
              )}
              onClick={send}
            >
              <Give />
              送信
            </button>
          </div>
        </>
      )}
    </section>
  );
}
