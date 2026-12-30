/**
 * The quick pick's look, in parts, for `Picker` and for every question DevHub
 * draws where the state is someone else's (`docs/native-picker.md`, "The quick
 * pick").
 */

import { LineSign } from "../signs";
import type { PickerItem } from "./Picker";
import type { ReactNode } from "react";

export function PickerHeader({
  title,
  question,
  step,
  headingId,
  questionId,
}: {
  readonly title: string;
  /** Absent where the title is itself the question. */
  readonly question?: ReactNode;
  readonly step?: number;
  readonly headingId?: string;
  readonly questionId?: string;
}) {
  return (
    <header className="picker-header">
      <div className="picker-heading">
        <h2 className="picker-title" id={headingId}>
          {title}
        </h2>
        {step === undefined || step < 2 ? null : (
          <span className="picker-step mac-caption">
            ステップ {String(step)}
          </span>
        )}
      </div>
      {question === undefined ? null : (
        <p className="picker-question mac-caption" id={questionId}>
          {question}
        </p>
      )}
    </header>
  );
}

export function SearchGlyph({
  backward = false,
  className,
}: {
  readonly backward?: boolean;
  readonly className?: string;
}) {
  return (
    <LineSign className={className} width="16" height="16" strokeWidth={1}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2 13.4 13.4" />
      {backward ? <path d="M7 9V5m-1.5 1.5L7 5l1.5 1.5" /> : null}
    </LineSign>
  );
}

export function PickerProblem({ children }: { readonly children: string }) {
  return <div className="picker-note-failure">{children}</div>;
}

export function PickerRowText({
  glyph,
  label,
  detail,
  unavailable,
}: Pick<PickerItem, "glyph" | "detail" | "unavailable"> & {
  readonly label: ReactNode;
}) {
  return (
    <>
      {/* There with no glyph too: every row's label starts on the one line, the query's. */}
      <span className="mac-list-glyph" aria-hidden={glyph ? undefined : true}>
        {glyph}
      </span>
      <span className="mac-list-text">
        <span className="mac-list-title">{label}</span>
        {/* In place of what else the row would say, and whole: it wraps. */}
        {unavailable !== undefined ? (
          <span className="mac-list-subtitle picker-unavailable">
            {unavailable}
          </span>
        ) : detail ? (
          <span className="mac-list-subtitle">{detail}</span>
        ) : null}
      </span>
    </>
  );
}
