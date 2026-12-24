/**
 * The keys of a card that waits for an answer: a request of the Agent's
 * (`RequestCard.tsx`) and a question of DevHub's (`CredentialQuestionCard.tsx`).
 *
 * As in the CLIs' own dialogs: 1–9 press its answers in order, Return the
 * primary one (`answerKey.ts`), and Esc goes back to the composer. In a question the digits are
 * its options' first and go on to the answers after the last of them, so one
 * digit is one thing in the whole card; they pick in the question the keyboard
 * is in. Return picks the option it is on, then goes on to the next question
 * still open, then answers. The send key is the primary answer from anywhere
 * in the card. Any other character is a message's: it goes to the composer,
 * and the keyboard with it.
 *
 * Which key does what is drawn where it acts: `data-key` on an answer and on
 * an option (`requests.css`), only while the card has the keyboard, and nowhere
 * is a digit drawn that does nothing. While the composer has it, the card
 * names the key that goes to it (`RequestEyebrow.tsx`). A digit that is no
 * answer's moves the card once: it was heard.
 *
 * The focus is in the composer while the card or an option has the keys
 * (`cardHold.ts`), and they come here before the composer sees them
 * (`heldKey`). A key an input method took is the composer's, whatever it is: a
 * digit it composes is a word's.
 *
 * The keyboard comes to a card as the person arrives at its conversation
 * (`ConversationSurface.tsx`). A key pressed in the first `QUIET_MS` after
 * that was meant for where they thought to be, before they could read what is
 * asked: it answers nothing. A digit is the start of a message then, and
 * Return does nothing.
 */

import type { KeyboardEvent } from "react";
import { submitsField } from "../../editor/page/personKeymap";
import { isImeComposing } from "../../model/ime";
import { answerKey } from "../components/shell/answerKey";
import { typesText } from "../typesText";
import { nudge } from "../motion";
import type { CardHold } from "./cardHold";
import {
  type RequestHandover,
  useFocusComposer,
  useRequestHandover,
} from "./ConversationContext";
import { turnPage, scrollLine } from "./pageKeys";

/** Where in a card the keyboard goes, when that is not the card itself: marked on the element. */
const HOME = "[data-card-home]:not(:disabled)";

/** What of `card` takes the keyboard: its first option or its field, else the card. */
export function cardHome(card: HTMLElement): HTMLElement {
  return card.querySelector<HTMLElement>(HOME) ?? card;
}

/** An option of a question (`QuestionForm.tsx`), whose digits are its question's. */
export const OPTION =
  ".conversation-request-questions .conversation-question-control";

/**
 * Whether `key` is the start of words: a character that is no answer (1–9)
 * and presses or scrolls nothing (Space).
 */
function startsWords(key: string): boolean {
  return [...key].length === 1 && !/^[\s0-9]$/u.test(key);
}

/** Return on an option: it is picked; picked already, the next question still open, or the answer. */
function goOn(card: HTMLElement, option: HTMLInputElement): void {
  if (!option.checked) {
    option.click();
    return;
  }
  const questions = [
    ...card.querySelectorAll<HTMLElement>(".conversation-question"),
  ];
  const here = questions.findIndex((one) => one.contains(option));
  const open = questions
    .slice(here + 1)
    .find((one) => one.querySelector(":checked, [data-filled]") === null);
  if (open === undefined) primary(card)?.click();
  else
    open
      .querySelector<HTMLElement>(
        ".conversation-question-control, .conversation-question-other",
      )
      ?.focus();
}

function primary(card: HTMLElement): HTMLButtonElement | null {
  return card.querySelector<HTMLButtonElement>(
    '[data-kind="primary"]:not(:disabled)',
  );
}

/** What an arrow goes over in a question: its options, then the field for words of the person's own. */
const ROWS = ".conversation-question-control, .conversation-question-other";

/**
 * The key `event`, pressed with `target` of `card` having the keys. One that
 * is the card's is taken (`preventDefault`); any other is left to what has the
 * focus.
 */
function cardKey(
  card: HTMLElement,
  target: HTMLElement,
  event: KeyboardEvent,
  focusComposer: () => void,
  handover: RequestHandover,
): void {
  const { key } = event;
  if (event.isDefaultPrevented() || isImeComposing(event.nativeEvent)) return;
  if (key === "Escape") {
    // Back to the composer, and not an interrupt: the surface would
    // read the same key as "stop the turn".
    event.preventDefault();
    event.stopPropagation();
    focusComposer();
    return;
  }
  if (target.matches("textarea")) return;
  const option =
    target instanceof HTMLInputElement && target.matches(OPTION)
      ? target
      : undefined;
  const answers = answerKey(event.nativeEvent, target);
  const submits = submitsField(event.nativeEvent);
  // Return alone answers on the card, on the band that scrolls what it acts
  // on, on an option and in a field: elsewhere in the card (a diff scrolled by
  // the keyboard) it would allow what the person was only reading.
  const here =
    target === card || target.matches("[data-request-scroll], input");
  if (answers === "held" || (answers === "answer" && (submits || here))) {
    event.preventDefault();
    if (answers === "held" || handover.early()) return;
    if (option === undefined || submits) primary(card)?.click();
    else goOn(card, option);
    return;
  }
  if (typesText(target)) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (startsWords(key)) {
    // Moved as the key goes down, so the character is typed there.
    handover.write();
    return;
  }
  if (!/^[1-9]$/u.test(key)) return;
  if (handover.early()) {
    if (event.repeat || !handover.write()) event.preventDefault();
    return;
  }
  // A checkbox of an elicitation's: no digit is its.
  if (option === undefined && target.matches("input")) return;
  event.preventDefault();
  if (event.repeat) return;
  const question =
    option?.closest(".conversation-question") ??
    card.querySelector(
      ".conversation-request-questions .conversation-question",
    );
  const picks = question?.querySelector<HTMLElement>(
    `[data-key="${key}"] :is(input, textarea)`,
  );
  if (picks != null) {
    picks.focus();
    if (picks instanceof HTMLInputElement) picks.click();
    return;
  }
  const answer = card.querySelector<HTMLButtonElement>(`[data-digit="${key}"]`);
  if (answer === null) nudge(card);
  else answer.click();
}

/** The keys of a card, pressed with the focus in it: on a button, in a field. */
export function useRequestKeys(): (
  event: KeyboardEvent<HTMLDivElement>,
) => void {
  const focusComposer = useFocusComposer();
  const handover = useRequestHandover();
  return (event) => {
    cardKey(
      event.currentTarget,
      event.target as HTMLElement,
      event,
      focusComposer,
      handover,
    );
  };
}

/**
 * A key pressed in the composer while what a card lent its focus for has the
 * keys: the card's, and what the browser would do with it there. The composer
 * is asked about what neither has a use for.
 */
export function heldKey(
  event: KeyboardEvent,
  hold: CardHold,
  focusComposer: () => void,
  handover: RequestHandover,
): void {
  const at = hold.at();
  const card = at?.closest<HTMLElement>(".conversation-request");
  if (at === undefined || card == null) return;
  cardKey(card, at, event, focusComposer, handover);
  if (
    !event.isDefaultPrevented() &&
    hold.at() === at &&
    !isImeComposing(event.nativeEvent)
  )
    browserKey(event, at, hold);
  if (event.isDefaultPrevented()) event.stopPropagation();
}

/** What a key does on a focused card or option by itself, done as the focus is not there. */
function browserKey(
  event: KeyboardEvent,
  at: HTMLElement,
  hold: CardHold,
): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const option = at instanceof HTMLInputElement ? at : undefined;
  const { key } = event;
  if (key === "Tab") {
    hold.step();
    return;
  }
  // A new line would be the start of a message nobody began.
  if (key === "Enter") {
    event.preventDefault();
    return;
  }
  if (key === " ") {
    event.preventDefault();
    if (option !== undefined) {
      if (!event.repeat) option.click();
    } else
      turnPage(
        {
          key: event.shiftKey ? "PageUp" : "PageDown",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        at,
      );
    return;
  }
  const up = key === "ArrowUp" || key === "ArrowLeft";
  if (!up && key !== "ArrowDown" && key !== "ArrowRight") return;
  event.preventDefault();
  if (option === undefined) {
    if (key === "ArrowUp" || key === "ArrowDown") scrollLine(at, up);
    return;
  }
  const rows = [
    ...(option
      .closest(".conversation-question")
      ?.querySelectorAll<HTMLElement>(ROWS) ?? []),
  ];
  const next = rows.at((rows.indexOf(option) + (up ? -1 : 1)) % rows.length);
  if (next === undefined || next === option) return;
  next.focus();
  // One answer is taken: going to an option is picking it, as with any radio.
  if (next instanceof HTMLInputElement && next.type === "radio") next.click();
}
