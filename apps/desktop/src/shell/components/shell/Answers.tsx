/**
 * The row of answers under a question (`docs/design-language.md`, "The
 * order of answers"): the one place that orders them. A surface that asks
 * hands each answer by its role and never by its place, so the order is the
 * same wherever DevHub asks.
 *
 * In a row the answers end at the trailing edge: the answer that goes on
 * (`default`) last, Cancel directly before it, a second answer
 * (`alternative`) before Cancel, and an answer that destroys before them
 * all, apart from where Return lands. Where there is no `default` (another
 * answer destroys) Cancel is last, and is what Return takes. A surface with
 * several other ways on (an escalation's options beside the recommended
 * one) hands them as `alternative` together; they keep their own order.
 *
 * What an extension contributes to the surface (`contribution`: a task's
 * entries, review-relay's 差分を開く) is not an answer to the question: in a
 * row it stands at the leading edge and the answers at the trailing edge, one
 * row with the space between, so the two read apart; in a column it comes
 * last.
 *
 * A row never leaves its surface. When the answers do not fit on one line
 * they stand in a column at the surface's width, the default on top and
 * Cancel last; only then, and only when a label is still wider than the
 * surface, is it cut with an ellipsis.
 */

import { onResize } from "../../onResize";
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";

export type AnswerRole =
  | "contribution"
  | "default"
  | "alternative"
  | "destructive"
  | "cancel";

/**
 * The role of a question's row at `index`, the first being the asker's own
 * way on: one that refuses is Cancel (`refuses`; an Agent's own choice says
 * the same as its tone, `deny`), and any other a second way on.
 */
export function answerRole(
  refuses: boolean,
  index: number,
): "default" | "alternative" | "cancel" {
  if (refuses) return "cancel";
  return index === 0 ? "default" : "alternative";
}

/** How an answer's button is drawn, by its role: the one that goes on is the primary. */
export function answerKind(role: AnswerRole): "primary" | undefined {
  return role === "default" ? "primary" : undefined;
}

/** The digit that gives the answer, or picks the option, at `index` of its question; past the ninth there is none. */
export function answerDigit(index: number): number | undefined {
  return index < 9 ? index + 1 : undefined;
}

/** Whether `key` is one of those digits. */
export function isAnswerDigit(key: string): boolean {
  return /^[1-9]$/u.test(key);
}

/** Leading to trailing. */
export const ANSWER_ROW: readonly AnswerRole[] = [
  "contribution",
  "destructive",
  "alternative",
  "cancel",
  "default",
];

/** Top to bottom, when the row does not fit. */
export const ANSWER_COLUMN: readonly AnswerRole[] = [
  "default",
  "alternative",
  "destructive",
  "cancel",
  "contribution",
];

/**
 * Whether the answers, side by side at their own widths, are wider than
 * their row, or one of them gives way (`flex-shrink`) and fills it: its own
 * width is not to be read then, and alone on its line it stands as in a
 * column. Each width is read to the whole pixel, so the sum can be half
 * a pixel over for each of them, the row's own among them: a row that is as
 * wide as its answers is not one they do not fit.
 */
function overflows(row: HTMLElement): boolean {
  const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
  const buttons = [...row.children] as HTMLElement[];
  const wide =
    buttons.reduce((sum, one) => sum + one.offsetWidth, 0) +
    gap * Math.max(0, buttons.length - 1);
  return (
    wide - row.clientWidth > (buttons.length + 1) / 2 ||
    buttons.some(
      (one) =>
        Number(getComputedStyle(one).flexShrink) > 0 &&
        one.offsetWidth >= row.clientWidth,
    )
  );
}

/** One role's button, or the alternatives' buttons in their own order. */
export type AnswerButtons =
  | ReactElement
  | readonly ReactElement[]
  | null
  | undefined;

/** The leading group of a row: its own box, so the answers can stand apart from it. */
function ContributionGroup({
  children,
}: {
  readonly children: AnswerButtons;
}): ReactNode {
  if (children === null || children === undefined) return null;
  if (Array.isArray(children) && children.length === 0) return null;
  return <div className="mac-answers-contribution">{children}</div>;
}

export function Answers({
  className,
  by,
  ...rest
}: {
  readonly className?: string;
  /** Each answer's button, by its role. */
  readonly by: Partial<Record<AnswerRole, AnswerButtons>>;
} & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">): ReactNode {
  const row = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState(false);
  // Measured as a row, whatever is drawn now: the labels' own widths
  // against the surface's.
  const measure = () => {
    const element = row.current;
    if (element === null) return;
    element.removeAttribute("data-column");
    const next = overflows(element);
    if (next) element.setAttribute("data-column", "");
    setColumn(next);
  };
  // After every draw: a label may have changed.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const element = row.current;
    return element === null ? undefined : onResize([element], measure);
  }, []);
  return (
    <div
      {...rest}
      ref={row}
      className={
        className === undefined ? "mac-answers" : `mac-answers ${className}`
      }
      data-column={column ? "" : undefined}
    >
      {(column ? ANSWER_COLUMN : ANSWER_ROW).map((role) =>
        role === "contribution" && !column ? (
          <ContributionGroup key={role}>{by[role]}</ContributionGroup>
        ) : (
          <Fragment key={role}>{by[role] ?? null}</Fragment>
        ),
      )}
    </div>
  );
}

/**
 * A question's rows drawn, each under its role (`answerRole`): `draw` is
 * handed the row, the role it has and its place among the rows. `first` is
 * the place of the first of them, when others stand before them.
 */
export function answersByRole<Row>(
  rows: readonly Row[],
  refuses: (row: Row) => boolean,
  draw: (
    row: Row,
    role: ReturnType<typeof answerRole>,
    index: number,
  ) => ReactElement,
  first = 0,
): Record<ReturnType<typeof answerRole>, ReactElement[]> {
  const by: Record<ReturnType<typeof answerRole>, ReactElement[]> = {
    default: [],
    alternative: [],
    cancel: [],
  };
  rows.forEach((row, at) => {
    const index = first + at;
    const role = answerRole(refuses(row), index);
    by[role].push(draw(row, role, index));
  });
  return by;
}
