/**
 * The row of answers under a question (`docs/design-language.md`, "The order of
 * answers").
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

export type AnswerRole = (typeof ANSWER_ROW)[number];

/**
 * The role of a question's row at `index`, the first being the asker's own way
 * on. An Agent's own choice says `refuses` as its tone, `deny`.
 */
export function answerRole(
  refuses: boolean,
  index: number,
): "default" | "alternative" | "cancel" {
  if (refuses) return "cancel";
  return index === 0 ? "default" : "alternative";
}

export function answerKind(role: AnswerRole): "primary" | undefined {
  return role === "default" ? "primary" : undefined;
}

/** Past the ninth there is none. */
export function answerDigit(index: number): number | undefined {
  return index < 9 ? index + 1 : undefined;
}

export function isAnswerDigit(key: string): boolean {
  return /^[1-9]$/u.test(key);
}

/** Leading to trailing. */
export const ANSWER_ROW = [
  "contribution",
  "destructive",
  "alternative",
  "cancel",
  "default",
] as const;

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

export type AnswerButtons =
  | ReactElement
  | readonly ReactElement[]
  | null
  | undefined;

/** Its own box, so the answers can stand apart from it. */
function ContributionGroup({
  children,
}: {
  readonly children: AnswerButtons;
}): ReactNode {
  if (children === null || children === undefined) return null;
  if (Array.isArray(children) && children.length === 0) return null;
  return <div className="mac-answers-contribution">{children}</div>;
}

export function AnswerRow({
  className,
  by,
  ...rest
}: {
  readonly className?: string;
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

/** `first` is the place of the first of `rows`, when others stand before them. */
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
