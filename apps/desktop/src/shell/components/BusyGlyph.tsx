/**
 * What a button that can be busy holds. The button says `data-busy` while it
 * works, and the two cross-fade (`macos.css`, `.mac-button-glyph`).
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
