/**
 * A `diffView` (`docs/extensions.md` "Code and diff views"). Inline is not
 * Monaco's diff editor but one read-only model of the merged lines ("Code in a
 * page" there says why); side by side is, over two read-only models.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DiffViewNode } from "../../../../../../packages/extension-api/devhub";
import { monaco } from "../../monaco/load";
import { mergeDiff, type MergedLine } from "../../../model/lineDiff";
import {
  bothNumbers,
  type DiffSide,
  numberWidth,
  sideBySide,
  sideOf,
  viewLineOf,
} from "./diffModel";
import type { ExtensionPage, NodeViewProps } from "./surface";
import { ViewKeys } from "./viewKeys";
import {
  drawPart,
  ComposerView,
  ThreadView,
  focusWhenPlaced,
  revealZone,
  Zones,
  hasMarks,
  hoverMarks,
  lineIn,
  marksOf,
  useMarks,
  selected,
  useEditorTheme,
  useActingKeys,
  ViewLine,
  ViewRefused,
  viewModel,
  viewOptions,
  type ComposerField,
  type ZoneSpec,
  useOneEditor,
} from "./viewParts";
import { layoutOnResize } from "../layoutOnResize";
import { fontOptions } from "../../monaco/options";
import { PLAIN_TEXT } from "../../../model/editorSettings";

export default function DiffView({
  page,
  region,
  node,
  focused,
}: NodeViewProps<DiffViewNode>) {
  const Diff = sideBySide(node) ? SideBySideDiff : InlineDiff;
  return (
    <Diff
      page={page}
      region={region}
      node={node}
      focused={focused}
      oldText={node.old.text}
      newText={node.new.text}
    />
  );
}

interface Props extends NodeViewProps<DiffViewNode> {
  readonly oldText: string;
  readonly newText: string;
}

/**
 * Given the keys when a new composer comes (the person asked for it) and on
 * `i`. Its zone is placed after the tree comes, so a focus asked before the
 * field exists waits for it.
 */
function useComposerFocus(node: DiffViewNode) {
  const field = useRef<ComposerField>({
    current: null,
    pending: false,
    reveal: () => undefined,
  });
  const id = node.composer?.id;
  const focus = () => {
    const element = field.current.current;
    if (element === null) {
      field.current.pending = true;
      return;
    }
    field.current.reveal();
    focusWhenPlaced(element);
  };
  useEffect(() => {
    if (id !== undefined) focus();
  }, [id]);
  return { field: field.current, focus };
}

function zonesOf(
  page: ExtensionPage,
  region: string,
  node: DiffViewNode,
  field: ComposerField,
  at: (line: number, side: DiffSide) => number | undefined,
): ZoneSpec[] {
  const out: ZoneSpec[] = [];
  for (const thread of node.threads ?? []) {
    const line = at(thread.line, thread.side);
    if (line === undefined) continue;
    out.push({
      key: `thread:${thread.id}`,
      after: line,
      content: <ThreadView page={page} node={node.id} thread={thread} />,
    });
  }
  const composer = node.composer;
  if (composer !== undefined) {
    const line = at(composer.line, composer.side);
    if (line !== undefined) {
      out.push({
        key: `composer:${composer.id}`,
        after: line,
        content: (
          <ComposerView
            page={page}
            region={region}
            composer={composer}
            focusRef={field}
          />
        ),
      });
    }
  }
  return out;
}

function InlineDiff({ page, region, node, focused, oldText, newText }: Props) {
  const lines = useMemo(() => mergeDiff(oldText, newText), [oldText, newText]);
  const merged = useRef<readonly MergedLine[]>(lines);
  merged.current = lines;
  const marks = useMarks(node);
  const { field, focus } = useComposerFocus(node);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const { theme, host, editor, keys, decorations } = useOneEditor({
    page,
    region,
    focused,
    marks,
    lineNumbers: "on",
    lineOf: (_, mark) => viewLineOf(merged.current, mark.line, sideOf(mark)),
    merged: () => merged.current,
    compose: () => {
      focusRef.current();
    },
  });

  // A layout effect: the text is in the model before the zones' effect places a
  // zone on one of its lines (a zone on a line not there yet is put on the
  // last, and stays there).
  useLayoutEffect(() => {
    if (editor === undefined || theme === undefined) return;
    const model = editor.getModel();
    if (model === null) return;
    const width = numberWidth(lines);
    editor.updateOptions({
      ...fontOptions(theme.font),
      lineNumbers: (n) => bothNumbers(lines[n - 1], width),
      lineNumbersMinChars: 2 * width + 2,
      glyphMargin: hasMarks(node),
    });
    const grounds: monaco.editor.IModelDeltaDecoration[] = lines.flatMap(
      (line, index) =>
        line.kind === "same"
          ? []
          : [
              {
                range: new monaco.Range(index + 1, 1, index + 1, 1),
                options: {
                  isWholeLine: true,
                  className: `devhub-view-${line.kind}`,
                  marginClassName: `devhub-view-${line.kind}`,
                },
              },
            ],
    );
    decorations.current ??= editor.createDecorationsCollection();
    drawPart(editor, model, decorations.current, {
      text: lines.map((line) => line.text).join("\n"),
      language: node.language,
      marks: marksOf(node),
      at: (mark) => viewLineOf(lines, mark.line, sideOf(mark)),
      grounds,
    });
    keys?.update(node);
  }, [editor, keys, lines, node, theme, decorations]);

  const composerLine =
    node.composer === undefined
      ? undefined
      : viewLineOf(lines, node.composer.line, node.composer.side);
  field.reveal = () => {
    if (editor !== undefined && composerLine !== undefined) {
      revealZone(editor, composerLine);
    }
  };
  return (
    <>
      <ViewRefused region={region} keys={keys} />
      <div
        ref={host}
        className="devhub-view-editor"
        data-view="diff"
        data-layout="inline"
        data-node={node.id}
      />
      <Zones
        editor={editor}
        text={lines}
        zones={zonesOf(page, region, node, field, (line, side) =>
          viewLineOf(lines, line, side),
        )}
      />
      <ViewLine keys={keys} />
    </>
  );
}

const SIDES = ["old", "new"] as const satisfies readonly DiffSide[];

function editorOn(
  diff: monaco.editor.IDiffEditor,
  side: DiffSide,
): monaco.editor.ICodeEditor {
  return side === "old" ? diff.getOriginalEditor() : diff.getModifiedEditor();
}

function SideBySideDiff({
  page,
  region,
  node,
  focused,
  oldText,
  newText,
}: Props) {
  const theme = useEditorTheme();
  const host = useRef<HTMLDivElement | null>(null);
  const [diff, setDiff] = useState<monaco.editor.IStandaloneDiffEditor>();
  const [keys, setKeys] = useActingKeys(focused);
  const marks = useMarks(node);
  const decorations = useRef<
    Map<DiffSide, monaco.editor.IEditorDecorationsCollection>
  >(new Map());
  const { field, focus } = useComposerFocus(node);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const ready = theme !== undefined;

  useEffect(() => {
    if (!ready || host.current === null) return;
    const original = viewModel("", PLAIN_TEXT);
    const modified = viewModel("", PLAIN_TEXT);
    const options = viewOptions(theme, "on", marks.current.length > 0);
    const made = monaco.editor.createDiffEditor(host.current, {
      ...options,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      originalEditable: false,
      readOnly: true,
      enableSplitViewResizing: true,
      renderIndicators: false,
      renderMarginRevertIcon: false,
      renderOverviewRuler: false,
      ignoreTrimWhitespace: false,
      hideUnchangedRegions: { enabled: false },
    });
    made.setModel({ original, modified });
    // The side the mouse last selected in is the one the Editor's copy copies.
    let last: monaco.editor.ICodeEditor = made.getModifiedEditor();
    const sides = SIDES.map((side) => ({ side, editor: editorOn(made, side) }));
    const listening = sides.flatMap(({ side, editor: one }) => [
      one.onMouseDown(() => {
        last = one;
      }),
      hoverMarks(
        one,
        () => marks.current.filter((mark) => sideOf(mark) === side),
        (mark) => mark.line,
      ),
    ]);
    const collections = decorations.current;
    const viewKeys = new ViewKeys({
      page,
      region,
      sides,
      selectedText: () => selected(last),
      compose: () => {
        focusRef.current();
      },
    });
    const unlayout = layoutOnResize(made, host.current);
    setDiff(made);
    setKeys(viewKeys);
    return () => {
      unlayout();
      viewKeys.dispose();
      setKeys(undefined);
      for (const one of listening) one.dispose();
      made.dispose();
      original.dispose();
      modified.dispose();
      collections.clear();
      setDiff(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one editor per drawn view
  }, [ready, page, region]);

  // Before the zones are placed, as in the inline view.
  useLayoutEffect(() => {
    if (diff === undefined || theme === undefined) return;
    const models = diff.getModel();
    if (models === null) return;
    diff.updateOptions({
      ...fontOptions(theme.font),
      glyphMargin: hasMarks(node),
    });
    for (const side of SIDES) {
      const one = editorOn(diff, side);
      const collection =
        decorations.current.get(side) ?? one.createDecorationsCollection();
      decorations.current.set(side, collection);
      const model = side === "old" ? models.original : models.modified;
      drawPart(one, model, collection, {
        text: side === "old" ? oldText : newText,
        language: node.language,
        marks: marksOf(node).filter((mark) => sideOf(mark) === side),
        at: (mark) => lineIn(model, mark.line),
      });
    }
    keys?.update(node);
  }, [diff, keys, oldText, newText, node, theme]);

  field.reveal = () => {
    const composer = node.composer;
    if (diff === undefined || composer === undefined) return;
    revealZone(editorOn(diff, composer.side), composer.line);
  };
  const lineOn =
    (side: DiffSide) =>
    (line: number, wanted: DiffSide): number | undefined =>
      wanted === side ? line : undefined;
  return (
    <>
      <ViewRefused region={region} keys={keys} />
      <div
        ref={host}
        className="devhub-view-editor"
        data-view="diff"
        data-layout="sideBySide"
        data-node={node.id}
      />
      <Zones
        editor={diff?.getOriginalEditor()}
        text={oldText}
        zones={zonesOf(page, region, node, field, lineOn("old"))}
      />
      <Zones
        editor={diff?.getModifiedEditor()}
        text={newText}
        zones={zonesOf(page, region, node, field, lineOn("new"))}
      />
      <ViewLine keys={keys} />
    </>
  );
}
