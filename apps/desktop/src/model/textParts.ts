/** Some of a text's characters: `[start, end)`, in UTF-16 units. */
export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

/** Whether `span` is all in `of`, which may be the same: of characters, or of lines. */
export const isSpanIn = (span: TextSpan, of: TextSpan): boolean =>
  span.start >= of.start && span.end <= of.end;

/**
 * A text cut where what was found in it stands: the words between as they
 * are, and each find in its place. `spans` in order, none over another.
 */
export function textParts<Span extends TextSpan>(
  text: string,
  spans: readonly Span[],
): readonly (string | Span)[] {
  const parts: (string | Span)[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    parts.push(span);
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
