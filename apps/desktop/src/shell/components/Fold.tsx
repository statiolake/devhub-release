/**
 * The words that open a plain fold: a `details`' `summary` that is no row,
 * its twisty first (`lists.css`).
 */

import type { ReactNode } from "react";

export function Fold({ children }: { readonly children: ReactNode }) {
  return (
    <summary>
      <span className="mac-twisty" aria-hidden="true" />
      {children}
    </summary>
  );
}
