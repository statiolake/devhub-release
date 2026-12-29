/**
 * A `codeView` (`docs/extensions.md` "Code in a page"): one
 * read-only model in the Editor's Monaco, Monarch's colouring, the file's
 * line numbers (a range's from its first line), folding off, the marks in
 * the column before the numbers. Its keys are read-only Vim's (
 * `viewKeys.ts`), in the view's own lines (a range's first is line 1).
 */

import { useEffect, useRef } from "react";
import type { CodeViewNode } from "../../../../../../packages/extension-api/devhub";
import { codeText } from "./diffModel";
import type { NodeViewProps } from "./surface";
import {
  drawPart,
  lineIn,
  ViewLine,
  ViewRefused,
  useOneEditor,
} from "./viewParts";
import { fontOptions } from "../../monaco/options";

export default function CodeView({
  page,
  region,
  node,
  focused,
}: NodeViewProps<CodeViewNode>) {
  const shown = codeText(node.source.text, node.lines);
  const first = useRef(1);
  first.current = shown.first;
  const marks = useRef(node.marks ?? []);
  marks.current = node.marks ?? [];
  const { theme, host, editor, keys, decorations } = useOneEditor({
    page,
    region,
    focused,
    marks,
    lineNumbers: (n) => String(n + first.current - 1),
    lineOf: (model, mark) => lineIn(model, mark.line - first.current + 1),
  });

  // What the part drew: the text, the language, the numbers, the marks.
  const { text, first: firstLine } = shown;
  useEffect(() => {
    if (editor === undefined || theme === undefined) return;
    const model = editor.getModel();
    if (model === null) return;
    editor.updateOptions({
      ...fontOptions(theme.font),
      lineNumbers: (n) => String(n + firstLine - 1),
      glyphMargin: (node.marks ?? []).length > 0,
    });
    decorations.current ??= editor.createDecorationsCollection();
    drawPart(editor, model, decorations.current, {
      text,
      language: node.language,
      marks: node.marks ?? [],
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
