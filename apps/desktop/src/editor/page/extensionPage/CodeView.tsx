/**
 * A `codeView` (`docs/extensions.md` "Code and diff views"). A view's own lines
 * count from 1, a range's too.
 */

import { useEffect, useRef } from "react";
import type { CodeViewNode } from "../../../../../../packages/extension-api/devhub";
import { codeText } from "./diffModel";
import type { NodeViewProps } from "./surface";
import {
  drawPart,
  hasMarks,
  lineIn,
  marksOf,
  useMarks,
  ViewLine,
  ViewRefused,
  useOneEditor,
} from "./viewParts";
import { fontOptions } from "../../monaco/options";

const numberOf = (n: number, first: number) => String(n + first - 1);

export default function CodeView({
  page,
  region,
  node,
  focused,
}: NodeViewProps<CodeViewNode>) {
  const shown = codeText(node.source.text, node.lines);
  const first = useRef(1);
  first.current = shown.first;
  const marks = useMarks(node);
  const { theme, host, editor, keys, decorations } = useOneEditor({
    page,
    region,
    focused,
    marks,
    lineNumbers: (n) => numberOf(n, first.current),
    lineOf: (model, mark) => lineIn(model, mark.line - first.current + 1),
  });

  const { text, first: firstLine } = shown;
  useEffect(() => {
    if (editor === undefined || theme === undefined) return;
    const model = editor.getModel();
    if (model === null) return;
    editor.updateOptions({
      ...fontOptions(theme.font),
      lineNumbers: (n) => numberOf(n, firstLine),
      glyphMargin: hasMarks(node),
    });
    decorations.current ??= editor.createDecorationsCollection();
    drawPart(editor, model, decorations.current, {
      text,
      language: node.language,
      marks: marksOf(node),
      at: (mark) => lineIn(model, mark.line - firstLine + 1),
    });
    keys?.update(node);
  }, [editor, keys, node, text, firstLine, theme, decorations]);

  return (
    <>
      <ViewRefused region={region} keys={keys} />
      <div
        ref={host}
        className="devhub-view-editor"
        data-view="code"
        data-node={node.id}
      />
      <ViewLine keys={keys} />
    </>
  );
}
