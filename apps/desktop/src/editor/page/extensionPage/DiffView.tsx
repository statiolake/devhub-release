/**
 * A `diffView` (`docs/editor-extensions.md` "Code in a page").
 *
 * - **Inline**: one read-only model of the merged lines (`model/lineDiff.ts`):
 *   unchanged, removed and added in order, the gutter showing both numbers
 *   (old, new), the removed and added grounds decorations in the theme's
 *   diff roles. Not Monaco's diff editor, so a cursor can stand on a removed
 *   line and a thread or the composer can stand under it.
 * - **Side by side**: Monaco's diff editor over two read-only models, each
 *   side with its own numbers, marks and zones.
 *
 * Marks go in the column before the numbers; threads and the composer are
 * view zones under their line, in the UI font (`viewParts.tsx`).
 */

import { Failure } from "../../../shell/components/shell/SurfaceState";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  DiffViewNode,
  ViewMark,
} from "../../../../../../packages/extension-api/devhub";
import { monaco } from "../../monaco/load";
import { mergeDiff, type MergedLine } from "../../../model/lineDiff";
import { bothNumbers, numberWidth, viewLineOf } from "./diffModel";
import type { ExtensionPage } from "./surface";
import { ViewKeys } from "./viewKeys";
import {
  ComposerView,
  ThreadView,
  focusWhenPlaced,
  revealZone,
  Zones,
  hoverMarks,
  markDecorations,
  selected,
  setText,
  sourceText,
  useEditorTheme,
  ViewLine,
  ViewRefused,
  viewLanguage,
  viewModel,
  viewOptions,
  type ComposerField,
  type ZoneSpec,
} from "./viewParts";
import { layoutOnResize } from "../layoutOnResize";
import { fontOptions } from "../../monaco/options";

type Side = "old" | "new";

export default function DiffView({
  page,
  region,
  node,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: DiffViewNode;
}) {
  const before = sourceText(node.old);
  const after = sourceText(node.new);
  const problem =
    "problem" in before
      ? before.problem
      : "problem" in after
        ? after.problem
        : undefined;
  if (problem !== undefined || !("text" in before) || !("text" in after)) {
    return (
      // Nothing to show in the view: the view's own state, in its place.
      <Failure summary={problem ?? "このビューのテキストがありません。"} />
    );
  }
  return node.layout === "inline" ? (
    <InlineDiff
      page={page}
      region={region}
      node={node}
      oldText={before.text}
      newText={after.text}
    />
  ) : (
    <SideBySideDiff
      page={page}
      region={region}
      node={node}
      oldText={before.text}
      newText={after.text}
    />
  );
}

interface Props {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: DiffViewNode;
  readonly oldText: string;
  readonly newText: string;
}

/**
 * The composer's field, given the keys when a new composer comes (the
 * person asked for it) and on `i`. Its zone is placed after the tree comes,
 * so a focus asked before the field exists waits for it (`ComposerView`).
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

/** The zones of one side: its threads and the composer, each under its view line. */
function zonesOf(
  page: ExtensionPage,
  node: DiffViewNode,
  field: ComposerField,
  at: (line: number, side: Side) => number | undefined,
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
            node={node.id}
            composer={composer}
            focusRef={field}
          />
        ),
      });
    }
  }
  return out;
}

function InlineDiff({ page, region, node, oldText, newText }: Props) {
  const theme = useEditorTheme();
  const host = useRef<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor>();
  const [keys, setKeys] = useState<ViewKeys>();
  const lines = useMemo(() => mergeDiff(oldText, newText), [oldText, newText]);
  const merged = useRef<readonly MergedLine[]>(lines);
  merged.current = lines;
  const marks = useRef<readonly ViewMark[]>(node.marks ?? []);
  marks.current = node.marks ?? [];
  const decorations = useRef<
    monaco.editor.IEditorDecorationsCollection | undefined
  >(undefined);
  const { field, focus } = useComposerFocus(node);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const ready = theme !== undefined;

  useEffect(() => {
    if (!ready || host.current === null) return;
    const model = viewModel("", "plaintext");
    const made = monaco.editor.create(host.current, {
      ...viewOptions(theme, "on", marks.current.length > 0),
      model,
    });
    const hover = hoverMarks(
      made,
      () => marks.current,
      (mark) => viewLineOf(merged.current, mark.line, mark.side ?? "new"),
    );
    const viewKeys = new ViewKeys({
      page,
      region,
      sides: [{ editor: made, merged: () => merged.current }],
      selectedText: () => selected(made),
      compose: () => {
        focusRef.current();
      },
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

  // A layout effect: the text is in the model before the zones' effect
  // places a zone on one of its lines (a zone on a line not there yet is
  // put on the last, and stays there).
  useLayoutEffect(() => {
    if (editor === undefined || theme === undefined) return;
    const model = editor.getModel();
    if (model === null) return;
    setText(model, lines.map((line) => line.text).join("\n"));
    monaco.editor.setModelLanguage(
      model,
      viewLanguage(node.language, node.new, node.old),
    );
    const width = numberWidth(lines);
    editor.updateOptions({
      ...fontOptions(theme),
      lineNumbers: (n) => bothNumbers(lines[n - 1], width),
      lineNumbersMinChars: 2 * width + 2,
      glyphMargin: (node.marks ?? []).length > 0,
    });
    const doc = editor.getDomNode()?.ownerDocument ?? document;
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
    decorations.current.set([
      ...grounds,
      ...markDecorations(doc, node.marks ?? [], (mark) =>
        viewLineOf(lines, mark.line, mark.side ?? "new"),
      ),
    ]);
    keys?.update(node);
  }, [editor, keys, lines, node, theme]);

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
        zones={zonesOf(page, node, field, (line, side) =>
          viewLineOf(lines, line, side),
        )}
      />
      <ViewLine keys={keys} />
    </>
  );
}

function SideBySideDiff({ page, region, node, oldText, newText }: Props) {
  const theme = useEditorTheme();
  const host = useRef<HTMLDivElement | null>(null);
  const [diff, setDiff] = useState<monaco.editor.IStandaloneDiffEditor>();
  const [keys, setKeys] = useState<ViewKeys>();
  const marks = useRef<readonly ViewMark[]>(node.marks ?? []);
  marks.current = node.marks ?? [];
  const decorations = useRef<
    Map<Side, monaco.editor.IEditorDecorationsCollection>
  >(new Map());
  const { field, focus } = useComposerFocus(node);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const ready = theme !== undefined;

  useEffect(() => {
    if (!ready || host.current === null) return;
    const original = viewModel("", "plaintext");
    const modified = viewModel("", "plaintext");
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
    const sides: [Side, monaco.editor.ICodeEditor][] = [
      ["old", made.getOriginalEditor()],
      ["new", made.getModifiedEditor()],
    ];
    const listening = sides.flatMap(([side, one]) => [
      one.onMouseDown(() => {
        last = one;
      }),
      hoverMarks(
        one,
        () => marks.current.filter((mark) => (mark.side ?? "new") === side),
        (mark) => mark.line,
      ),
    ]);
    const collections = decorations.current;
    const viewKeys = new ViewKeys({
      page,
      region,
      sides: sides.map(([side, editor]) => ({ editor, side })),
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

  // Before the zones are placed, as the inline view's.
  useLayoutEffect(() => {
    if (diff === undefined || theme === undefined) return;
    const models = diff.getModel();
    if (models === null) return;
    setText(models.original, oldText);
    setText(models.modified, newText);
    const language = viewLanguage(node.language, node.new, node.old);
    monaco.editor.setModelLanguage(models.original, language);
    monaco.editor.setModelLanguage(models.modified, language);
    diff.updateOptions({
      ...fontOptions(theme),
      glyphMargin: (node.marks ?? []).length > 0,
    });
    for (const [side, one] of [
      ["old", diff.getOriginalEditor()],
      ["new", diff.getModifiedEditor()],
    ] as const) {
      const doc = one.getDomNode()?.ownerDocument ?? document;
      const collection =
        decorations.current.get(side) ?? one.createDecorationsCollection();
      decorations.current.set(side, collection);
      const count = one.getModel()?.getLineCount() ?? 0;
      collection.set(
        markDecorations(
          doc,
          (node.marks ?? []).filter((mark) => (mark.side ?? "new") === side),
          (mark) =>
            mark.line >= 1 && mark.line <= count ? mark.line : undefined,
        ),
      );
    }
    keys?.update(node);
  }, [diff, keys, oldText, newText, node, theme]);

  field.reveal = () => {
    const composer = node.composer;
    if (diff === undefined || composer === undefined) return;
    revealZone(
      composer.side === "old"
        ? diff.getOriginalEditor()
        : diff.getModifiedEditor(),
      composer.line,
    );
  };
  const lineOn =
    (side: Side) =>
    (line: number, wanted: Side): number | undefined =>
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
        zones={zonesOf(page, node, field, lineOn("old"))}
      />
      <Zones
        editor={diff?.getModifiedEditor()}
        text={newText}
        zones={zonesOf(page, node, field, lineOn("new"))}
      />
      <ViewLine keys={keys} />
    </>
  );
}
