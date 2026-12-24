/**
 * Coloured code: each token in its colour of the light and of the dark theme,
 * which the stylesheet picks from. One with no colour of its own is plain text.
 */

import type { CSSProperties } from "react";
import type { Token } from "./highlight";

export function Tokens({ tokens }: { readonly tokens: readonly Token[] }) {
  return (
    <>
      {tokens.map((token, at) =>
        token.light === undefined && token.dark === undefined ? (
          token.text
        ) : (
          <span
            key={at}
            style={
              {
                "--code-light": token.light ?? "currentColor",
                "--code-dark": token.dark ?? "currentColor",
              } as CSSProperties
            }
          >
            {token.text}
          </span>
        ),
      )}
    </>
  );
}
