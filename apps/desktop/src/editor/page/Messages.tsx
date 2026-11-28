/**
 * The message row (`docs/editor.md` "The command line, messages and status
 * lines"): the row the command line takes while one is typed, showing the
 * last message otherwise, an `E…` error in the error token's colour
 * (`messages.ts` decides what shows).
 */

import type { Rect } from "../session/layout";
import { box } from "./CommandLine";

export function Messages({
  rect,
  message,
}: {
  readonly rect: Rect;
  readonly message:
    | { readonly text: string; readonly error: boolean }
    | undefined;
}) {
  return (
    <div
      className="devhub-editor-cmdline"
      data-error={message?.error ? "" : undefined}
      style={box(rect)}
    >
      {message?.text ?? ""}
    </div>
  );
}
