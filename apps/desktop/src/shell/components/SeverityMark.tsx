/** How grave something is. */
type Severity = "error" | "warning" | "info" | "hint";

/** The classes that draw a severity: the codicon in its colour (`styles/surfaces.css`). */
export const severityClass = (level: Severity): string =>
  `mac-severity mac-severity-${level}`;

/** How grave something is, as its mark: the codicon in its colour (`styles/surfaces.css`), never a letter. */
export function SeverityMark({
  level,
  className,
}: {
  readonly level: Severity;
  readonly className?: string;
}) {
  const mark = severityClass(level);
  return (
    <span
      className={className === undefined ? mark : `${className} ${mark}`}
      aria-hidden="true"
    />
  );
}
