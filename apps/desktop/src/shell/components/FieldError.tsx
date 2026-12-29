import type { ReactNode } from "react";

/** Why what a field holds, or what was asked, is not taken: under it, and read out as it appears. */
export function FieldError({
  id,
  children,
}: {
  /** What the field is described by (`aria-describedby`). */
  readonly id?: string;
  readonly children: ReactNode;
}) {
  return (
    <p id={id} className="mac-field-note" data-tone="error" role="alert">
      {children}
    </p>
  );
}
