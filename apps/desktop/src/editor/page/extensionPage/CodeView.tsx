/**
 * A `codeView` (`docs/extensions.md` "Code in a page"): one
 * read-only model in the Editor's Monaco, Monarch's colouring, the file's
 * line numbers (a range's from its first line), folding off, the marks in
 * the column before the numbers. Its keys are read-only Vim's (
 * `viewKeys.ts`), in the view's own lines (a range's first is line 1).
 */

import { useEffect, useRef, useState } from "react";
import type { CodeViewNode } from "../../../../../../packages/extension-api/devhub";
import { monaco } from "../../monaco/load";
import { codeText } from "./diffModel";
import type { ExtensionPage } from "./surface";
import { ViewKeys } from "./viewKeys";
import {
  hoverMarks,
  markDecorations,
  selected,
  setText,
  useEditorTheme,
  ViewLine,
  ViewRefused,
  viewModel,
  viewOptions,
} from "./viewParts";
import { layoutOnResize } from "../layoutOnResize";
import { fontOptions } from "../../monaco/options";

export default function CodeView({
  page,
  region,
  node,
  focused,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: CodeViewNode;
  /** The page's keys act on this view. */
  readonly focused: boolean;
}) {
  const theme = useEditorTheme();
  const host = useRef<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor>();
  const [keys, setKeys] = useState<ViewKeys>();
  useEffect(() => {
    keys?.setKeys(focused);
  }, [keys, focused]);
  const shown = codeText(node.source.text, node.lines);
  const first = useRef(1);
  first.current = shown.first;
  const marks = useRef(node.marks ?? []);
  marks.current = node.marks ?? [];
  const ready = theme !== undefined;
  const decorations = useRef<
    monaco.editor.IEditorDecorationsCollection | undefined
  >(undefined);

  useEffect(() => {
    if (!ready || host.current === null) return;
    const model = viewModel("", "plaintext");
    const made = monaco.editor.create(host.current, {
      ...viewOptions(
        theme,
        (n) => String(n + first.current - 1),
        marks.current.length > 0,
      ),
      model,
    });
    const at = (mark: { readonly line: number }) => {
      const line = mark.line - first.current + 1;
      return line >= 1 && line <= model.getLineCount() ? line : undefined;
    };
    const hover = hoverMarks(made, () => marks.current, at);
    const viewKeys = new ViewKeys({
      page,
      region,
      sides: [{ editor: made }],
      selectedText: () => selected(made),
    });
    const unlayout = layoutOnResize(made, host.current);
    setEditor(made);
    setKeys(viewKeys);
    return () => {
      unlayout();
      viewKeys.dispose();
      setKeys(undefined);
      hover.dispose();
      made.dispose();
      model.dispose();
      decorations.current = undefined;
      setEditor(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one editor per drawn view
  }, [ready, page, region]);

  // What the part drew: the text, the language, the numbers, the marks.
  const { text, first: firstLine } = shown;
  useEffect(() => {
    if (editor === undefined || theme === undefined) return;
    const model = editor.getModel();
    if (model === null) return;
    setText(model, text);
    monaco.editor.setModelLanguage(model, node.language ?? "plaintext");
    editor.updateOptions({
      ...fontOptions(theme),
      lineNumbers: (n) => String(n + firstLine - 1),
      glyphMargin: (node.marks ?? []).length > 0,
    });
    decorations.current ??= editor.createDecorationsCollection();
    decorations.current.set(
      markDecorations(
        editor.getDomNode()?.ownerDocument ?? document,
        node.marks ?? [],
        (mark) => {
          const line = mark.line - firstLine + 1;
          return line >= 1 && line <= model.getLineCount() ? line : undefined;
        },
      ),
    );
    keys?.update(node);
  }, [editor, keys, node, text, firstLine, theme]);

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
