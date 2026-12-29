/**
 * The line a card that waits for an answer starts with: what it is, and, while
 * the composer has the keys, the key that goes to it (`requests.css` says
 * when).
 */

import type { ReactNode } from "react";
import { QuestionWay } from "../components/shell/QuestionWay";

export function RequestEyebrow({ children }: { readonly children: ReactNode }) {
  return (
    <div className="conversation-request-eyebrow" aria-hidden="true">
      <span className="mac-dot mac-breathes conversation-waiting-mark" />
      {children}
      <QuestionWay className="conversation-request-way" />
    </div>
  );
}
