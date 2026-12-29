/** What a meter's parts are, each with its swatch and its figure (`.tm-meter`). */

import type { ReactNode } from "react";

export function Legend({
  label,
  parts,
}: {
  readonly label: string;
  readonly parts: readonly {
    readonly key: string;
    readonly label: string;
    readonly figure: string;
    readonly more?: ReactNode;
  }[];
}) {
  return (
    <ul className="tm-legend" aria-label={label}>
      {parts.map((part) => (
        <li key={part.key}>
          <span className="tm-swatch" data-part={part.key} aria-hidden="true" />
          <span className="tm-caption">{part.label}</span>
          <span className="tm-figure">{part.figure}</span>
          {part.more}
        </li>
      ))}
    </ul>
  );
}
