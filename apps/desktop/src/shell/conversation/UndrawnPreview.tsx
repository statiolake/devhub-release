import { CodeBlock } from "./CodeBlock";
import type { PreviewProps } from "./Preview";

export function UndrawnPreview({
  code,
  info,
  what,
  error,
}: Pick<PreviewProps, "code" | "info"> & {
  /** What was to be drawn: 「スライド」. */
  readonly what: string;
  readonly error: string;
}) {
  return (
    <div className="conversation-diagram-failed">
      <CodeBlock code={code} info={info} settled />
      <p className="conversation-diagram-error" role="note">
        {what}を描画できません: {error}
      </p>
    </div>
  );
}
