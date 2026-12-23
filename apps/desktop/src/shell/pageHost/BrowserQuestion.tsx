/** What a site, or a page's own dialog, asks the person, over its page. */

import { Answers, answerRole } from "../components/shell/Answers";
import { answerKey } from "../components/shell/answerKey";
import { typesText } from "../typesText";
import { sitePermissionWords } from "../../model/sitePermissions";
import { usePressGuard } from "../window/byItself";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { TYPING_QUIET_MS } from "../../model/quiet";
import { isImeComposing } from "../../model/ime";
import { QuestionWay } from "../components/shell/QuestionWay";
import { nudge } from "../motion";
import { registerQuestion } from "../window/questionHere";
import {
  type BrowserDialogSubject,
  type BrowserPromptWire,
  type PageHostAction,
} from "../../ipc/pageHost";

/** A site's host, as the person names it: `example.com`, not its origin. */
function siteHost(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

/**
 * What a site, or a link to another app, asks the person — a permission,
 * a download among them, all in one sentence with one set of answers
 * (`model/sitePermissions.ts`) — leaving for another app, a page's own dialog
 * (`DialogQuestion`): a float over the
 * top of the page, never a band above it. A question must not move what the
 * person is pointing at (a band pushed the page down, and the second click
 * at the same place met another link), nor take the press meant for what it
 * came up over (`window/byItself.ts`). None is given the keys by itself: the
 * person goes to it with `focus_question` (`useQuestionKeys`).
 */
export function BrowserQuestion(asked: Asked) {
  const { subject } = asked.prompt;
  return subject.kind === "dialog" ? (
    <DialogQuestion {...asked} subject={subject} />
  ) : (
    <SiteQuestion {...asked} subject={subject} />
  );
}

/** A question, and the pane it is asked in. */
interface Asked {
  readonly prompt: BrowserPromptWire;
  readonly act: (action: PageHostAction) => void;
  /** Its pane, whose keys can go to it. */
  readonly pane: RefObject<HTMLElement | null>;
  /** Its pane has the keys: the way to it is seen (`pageHost.css`). */
  readonly focused: boolean;
  /** The keys back to the page. */
  readonly toPage: () => void;
}

/**
 * The keyboard of a question over a page. Nothing the person types answers it
 * until they press the key that goes to it (`focus_question`), which DevHub
 * hears before any page: no key meant for the page is an answer, and no page
 * can press one here. On the question 1–9 press its answers in order and
 * Return the one that goes on (`answerKey.ts`), as on every card that waits
 * (`conversation/requestKeys.ts`); in its field the digits are the field's. A key
 * held down since before, or pressed as the question has only just come up,
 * answers nothing. Esc gives the keys back to the page while the question
 * waits on, and an answer given from here gives them back too.
 */
function useQuestionKeys({ prompt, act, pane, toPage }: Asked): {
  readonly ref: RefObject<HTMLElement | null>;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly answer: (word: string, text?: string) => void;
} {
  const ref = useRef<HTMLElement | null>(null);
  const appeared = useRef(performance.now());
  useEffect(
    () =>
      registerQuestion({
        element: () => pane.current,
        go: () => {
          const card = ref.current;
          (card?.querySelector<HTMLElement>("input") ?? card)?.focus();
        },
      }),
    [pane],
  );
  return {
    ref,
    answer: (word, text) => {
      const here = ref.current?.contains(document.activeElement) === true;
      act({
        kind: "answer-prompt",
        id: prompt.id,
        word,
        ...(text === undefined ? {} : { text }),
      });
      if (here) toPage();
    },
    onKeyDown: (event) => {
      const card = ref.current;
      const { key } = event;
      if (card === null || isImeComposing(event.nativeEvent)) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (plain && key === "Escape") {
        event.preventDefault();
        toPage();
        return;
      }
      const target = event.target as Element;
      const answers = answerKey(event.nativeEvent, target);
      const digit = plain && /^[1-9]$/u.test(key) && !typesText(target);
      if (answers === undefined && !digit && key !== "Enter") return;
      const early = performance.now() - appeared.current < TYPING_QUIET_MS;
      if (event.repeat || early) {
        event.preventDefault();
        return;
      }
      // Return on an answer presses that one, and on what is only read in the
      // question (a long link, scrolled by the keyboard) it is no answer.
      const here = target === card || target.matches("input");
      if (!digit && !(here && answers === "answer")) return;
      event.preventDefault();
      const pressed = card.querySelector<HTMLButtonElement>(
        digit ? `[data-key="${key}"]` : '[data-kind="primary"]',
      );
      if (pressed === null) nudge(card);
      else pressed.click();
    },
  };
}

/** What a site, or a link to another app, asks. */
function SiteQuestion({
  subject,
  ...asked
}: Asked & {
  readonly subject: Exclude<BrowserPromptWire["subject"], BrowserDialogSubject>;
}) {
  const guard = usePressGuard();
  const { ref, onKeyDown, answer } = useQuestionKeys(asked);
  return (
    <div
      ref={ref as RefObject<HTMLDivElement | null>}
      className="browser-note browser-question"
      role="alert"
      data-pane-keys={asked.focused ? "" : undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      {...guard}
    >
      <div className="browser-note-text">
        {subject.kind === "permission" ? (
          <>
            {subject.origin === "" ? (
              "このページ"
            ) : (
              <>
                <b>{siteHost(subject.origin)}</b>{" "}
              </>
            )}
            に{sitePermissionWords(subject.permissions)}を許可しますか？
            {subject.file === undefined ? null : (
              <span className="browser-question-url" title={subject.file}>
                {subject.file}
              </span>
            )}
          </>
        ) : (
          <>
            このリンクを DevHub の外で開きますか？
            {/* However long the link: wrapped anywhere, a few lines at most
                and the rest scrolled to, never wider than the question. */}
            <span className="browser-question-url" title={subject.url}>
              {subject.url}
            </span>
          </>
        )}
      </div>
      <QuestionWay className="browser-question-way" />
      <PromptAnswers rows={asked.prompt.rows} answer={answer} />
    </div>
  );
}

/**
 * A question's answers, each by its role (`answerRole`), numbered in the
 * rows' order. In a form (`submits`) the one that goes on is its submit,
 * which answers it.
 */
function PromptAnswers({
  rows,
  answer,
  submits = false,
}: {
  readonly rows: BrowserPromptWire["rows"];
  readonly answer: (word: string) => void;
  readonly submits?: boolean;
}) {
  const of = (role: ReturnType<typeof answerRole>) =>
    rows.flatMap((row, index) =>
      answerRole(row, index) !== role
        ? []
        : [
            <button
              type={submits && role === "default" ? "submit" : "button"}
              key={row.word}
              className="mac-button"
              data-kind={role === "default" ? "primary" : undefined}
              data-key={index + 1}
              onClick={
                submits && role === "default"
                  ? undefined
                  : () => answer(row.word)
              }
            >
              {row.label}
            </button>,
          ],
    );
  return (
    <Answers
      by={{
        cancel: of("cancel"),
        alternative: of("alternative"),
        default: of("default"),
      }}
    />
  );
}

/**
 * A page's `alert`, `confirm` or `prompt`, or its ask to stay as it is
 * left (`beforeunload`), in the question float instead of a native box
 * (`main/browser/pageDialogs.ts`): the site, the page's words, a field for
 * a prompt, and its answers — OK alone for an alert, キャンセル and OK,
 * とどまる and 離れる. DevHub's own question before a form is sent again
 * (`resend`) is asked here too. On an Agent's page the Agent may answer it as well;
 * whoever answers first answers it.
 */
function DialogQuestion({
  subject,
  ...asked
}: Asked & { readonly subject: BrowserDialogSubject }) {
  const { prompt } = asked;
  const [text, setText] = useState(subject.defaultText ?? "");
  const guard = usePressGuard();
  const keys = useQuestionKeys(asked);
  const answer = (word: string) => {
    // What is typed goes with the answer that goes on.
    keys.answer(
      word,
      subject.dialogType === "prompt" && word === prompt.rows[0]?.word
        ? text
        : undefined,
    );
  };
  return (
    <form
      ref={keys.ref as RefObject<HTMLFormElement | null>}
      tabIndex={-1}
      onKeyDown={keys.onKeyDown}
      className="browser-note browser-question browser-question-dialog"
      role="alert"
      data-pane-keys={asked.focused ? "" : undefined}
      {...guard}
      onSubmit={(event) => {
        event.preventDefault();
        const [first] = prompt.rows;
        if (first !== undefined) answer(first.word);
      }}
    >
      <div className="browser-note-text">
        {subject.dialogType === "beforeunload" ? (
          <>
            <b>{siteHost(subject.origin)}</b>{" "}
            のページは、離れる前に確かめるよう求めています。入力した内容が失われるかもしれません。
            <span className="browser-question-who">
              離れるを選んだら、もう一度同じ操作をしてください
              （アドレスを入力していたなら DevHub が開き直します）。
            </span>
          </>
        ) : subject.dialogType === "resend" ? (
          <>
            このページは、<b>{siteHost(subject.origin)}</b>{" "}
            にフォームを送信した答えです。読み込み直すと、同じ内容をもう一度送信し、このページで入力した内容は失われます。
            <span className="browser-question-who">
              注文や登録が二重になることがあります。送信せずに同じアドレスを開くには、アドレスの欄で
              Enter を押してください。
            </span>
          </>
        ) : (
          <>
            <b>{siteHost(subject.origin)}</b> のページからのメッセージ
            <span className="browser-question-message">{subject.message}</span>
          </>
        )}
        {subject.agent === undefined ? null : (
          <span className="browser-question-who">
            {subject.agent} が操作中のページです。{subject.agent}{" "}
            が答えることもできます。
          </span>
        )}
        {subject.dialogType === "prompt" ? (
          <input
            className="mac-field"
            aria-label="ページへの入力"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        ) : null}
      </div>
      <QuestionWay className="browser-question-way" />
      <PromptAnswers rows={prompt.rows} answer={answer} submits />
    </form>
  );
}
