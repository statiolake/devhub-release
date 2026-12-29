/**
 * The quick pick's look, in parts: the header band, the search glyph and a
 * row's text. `Picker` is drawn from them, and so is every question DevHub
 * draws where the state is someone else's. One look, whoever decides
 * (`docs/native-picker.md`, "The quick pick").
 */

import { LineSign } from "../signs";
import type { PickerItem } from "./Picker";
import type { ReactNode } from "react";

/** What is being asked, and why: one band, the title over its sentence. */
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

/** A magnifier, wherever a search is said: with an arrow up for one that goes backward. */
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

/** A failure in the sheet's note: the error's mark, then the sentence. */
export function PickerProblem({ children }: { readonly children: string }) {
  return <div className="picker-note-failure">{children}</div>;
}

/** A row's glyph, name and second line, inside its `mac-list-row`. */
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
      {/* The glyph's column is there with no glyph too: every row's label
          starts on the one line, the query's (the design language, "Picker
          and command line"). */}
      <span className="mac-list-glyph" aria-hidden={glyph ? undefined : true}>
        {glyph}
      </span>
      <span className="mac-list-text">
        <span className="mac-list-title">{label}</span>
        {/* A row that cannot be chosen says why on its second line, in
            place of what else it would say, and whole: it wraps. */}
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
