/**
 * What a button that can be busy holds: its own label or glyph and the
 * spinner in one box. The button says `data-busy` while it works, and the
 * two cross-fade (`macos.css`, `.mac-button-glyph`); its width never
 * changes, and its words stay what it does.
 */

import type { ReactNode } from "react";

export function BusyGlyph({ children }: { readonly children: ReactNode }) {
  return (
    <span className="mac-button-glyph">
      <span>{children}</span>
      <span className="mac-spinner" aria-hidden="true" />
    </span>
  );
}
