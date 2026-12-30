/**
 * What a `codeView` and a `diffView` share (`docs/extensions.md` "Code and diff
 * views").
 *
 * Monaco never takes a key here: the page's listener has them, and a zone's
 * composer is a `PAGE_INPUT` that listener leaves alone.
 */

import { isLeaving } from "../../../shell/components/shell/leavesBy";
import { isLaidOut, keysBack } from "../../../shell/window/focusAt";
import { ownBox } from "../../../shell/cssZoom";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type {
  Action,
  Composer,
  Thread,
  ViewMark,
} from "../../../../../../packages/extension-api/devhub";
import type { EditorThemeWire } from "../../../ipc/editor";
import { readKey } from "../../monaco/keys";
import { usePageNotices } from "../../../shell/pageNotices/registry";
import { monaco } from "../../monaco/load";
import { readingOptions } from "../../monaco/options";
import { subscribeEditorTheme, wornEditorTheme } from "../../monaco/theme";
import { PageButton } from "./PageButton";
import { MarkdownView } from "./Display";
import { submitsField } from "../personKeymap";
import { PAGE_INPUT } from "./List";
import { TONES } from "./tone";
import { windowBlurred } from "./windowBlurred";
import type { ExtensionPage } from "./surface";
import { ViewKeys } from "./viewKeys";
import { layoutOnResize } from "../layoutOnResize";
import type { MergedLine } from "../../../model/lineDiff";
import { CommandLine } from "../CommandLine";
import { isSearchLine } from "../../core/cmdline";
import { hasLine } from "../../core/buffer";
import { PLAIN_TEXT } from "../../../model/editorSettings";

interface Marked {
  readonly marks?: readonly ViewMark[];
}

export const marksOf = (node: Marked): readonly ViewMark[] => node.marks ?? [];

export const hasMarks = (node: Marked): boolean => marksOf(node).length > 0;

/** The node's marks as last drawn, for what reads them after the render. */
export function useMarks(node: Marked): RefObject<readonly ViewMark[]> {
  const marks = useRef(marksOf(node));
  marks.current = marksOf(node);
  return marks;
}

/** None until main's first word. */
export function useEditorTheme(): EditorThemeWire | undefined {
  return useSyncExternalStore(subscribeEditorTheme, wornEditorTheme);
}

export function useActingKeys(focused: boolean) {
  const [keys, setKeys] = useState<ViewKeys>();
  useEffect(() => {
    keys?.setKeys(focused);
  }, [keys, focused]);
  return [keys, setKeys] as const;
}

let models = 0;

/** Never a buffer's or a file's model. */
export function viewModel(
  text: string,
  language: string,
): monaco.editor.ITextModel {
  models += 1;
  return monaco.editor.createModel(
    text,
    language,
    monaco.Uri.from({ scheme: "devhub-view", path: `/${String(models)}` }),
  );
}

/** Only when it changed: a part draws its whole tree again often. */
function setText(model: monaco.editor.ITextModel, text: string): void {
  if (model.getValue() !== text) model.setValue(text);
}

export function viewOptions(
  theme: EditorThemeWire,
  lineNumbers: monaco.editor.LineNumbersType,
  marks: boolean,
): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    ...readingOptions(theme.font),
    readOnlyMessage: { value: "" },
    folding: false,
    lineNumbers,
    glyphMargin: marks,
    lineDecorationsWidth: 6,
  };
}

export function lineIn(
  model: monaco.editor.ITextModel | null,
  line: number,
): number | undefined {
  return model !== null && hasLine(model, line) ? line : undefined;
}

/** Each mark's look (glyph and tone) is a class of its own in one style element. */
const markClasses = new Map<string, string>();

/** Each character by its code point, so any text is a CSS string. */
function cssString(text: string): string {
  return `"${[...text].map((c) => `\\${(c.codePointAt(0) ?? 0).toString(16)} `).join("")}"`;
}

export function markClass(doc: Document, mark: ViewMark): string {
  const key = `${mark.tone ?? ""}\u0000${mark.glyph}`;
  const known = markClasses.get(key);
  if (known !== undefined && doc.getElementById("devhub-view-marks")) {
    return known;
  }
  let style = doc.getElementById("devhub-view-marks");
  if (style === null) {
    style = doc.createElement("style");
    style.id = "devhub-view-marks";
    doc.head.append(style);
    markClasses.clear();
  }
  const name = `devhub-view-mark-${String(markClasses.size)}`;
  markClasses.set(key, name);
  style.append(
    `.${name}::before { content: ${cssString(mark.glyph)}; color: ${
      TONES[mark.tone ?? "hint"].color
    }; }\n`,
  );
  return name;
}

/** A mark `at` gives no line is not shown. */
function markDecorations(
  doc: Document,
  marks: readonly ViewMark[],
  at: (mark: ViewMark) => number | undefined,
): monaco.editor.IModelDeltaDecoration[] {
  return marks.flatMap((mark) => {
    const line = at(mark);
    if (line === undefined) return [];
    return [
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `devhub-view-mark ${markClass(doc, mark)}`,
        },
      },
    ];
  });
}

export function drawPart(
  editor: monaco.editor.ICodeEditor,
  model: monaco.editor.ITextModel,
  decorations: monaco.editor.IEditorDecorationsCollection,
  {
    text,
    language = PLAIN_TEXT,
    marks,
    at,
    grounds = [],
  }: {
    readonly text: string;
    readonly language: string | undefined;
    readonly marks: readonly ViewMark[];
    readonly at: (mark: ViewMark) => number | undefined;
    readonly grounds?: readonly monaco.editor.IModelDeltaDecoration[];
  },
): void {
  setText(model, text);
  monaco.editor.setModelLanguage(model, language);
  decorations.set([
    ...grounds,
    ...markDecorations(
      editor.getDomNode()?.ownerDocument ?? document,
      marks,
      at,
    ),
  ]);
}

export function hoverMarks(
  editor: monaco.editor.ICodeEditor,
  marks: () => readonly ViewMark[],
  at: (mark: ViewMark) => number | undefined,
): monaco.IDisposable {
  return editor.onMouseMove((event) => {
    const node = editor.getDomNode();
    if (node === null) return;
    const line = event.target.position?.lineNumber;
    const mark =
      event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN
        ? marks().find((one) => at(one) === line && one.hover !== undefined)
        : undefined;
    node.title = mark?.hover ?? "";
  });
}

export function selected(editor: monaco.editor.ICodeEditor): string {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (model === null || selection === null || selection.isEmpty()) return "";
  return model.getValueInRange(selection, monaco.editor.EndOfLinePreference.LF);
}

export interface ZoneSpec {
  readonly key: string;
  /** The view line it stands under. */
  readonly after: number;
  readonly content: ReactNode;
}

interface Placed {
  readonly id: string;
  readonly dom: HTMLDivElement;
  readonly observer: ResizeObserver;
}

/** The zones of one editor, each a React portal as tall as what is drawn in it. */
export function Zones({
  editor,
  text,
  zones,
}: {
  readonly editor: monaco.editor.ICodeEditor | undefined;
  /**
   * The model's text (or what it is made from): a new one places every zone
   * again.
   */
  readonly text: unknown;
  readonly zones: readonly ZoneSpec[];
}) {
  const placed = useRef(new Map<string, Placed>());
  const [, drawn] = useState(0);
  // A new text replaces the model's lines, and a zone kept across it would stay
  // where the old lines put it.
  const texts = useRef<{ text: unknown; generation: number }>({
    text,
    generation: 0,
  });
  if (texts.current.text !== text) {
    texts.current = { text, generation: texts.current.generation + 1 };
  }
  const generation = String(texts.current.generation);
  const placeOf = (zone: ZoneSpec) =>
    `${zone.key}@${String(zone.after)}#${generation}`;
  const wanted = zones.map(placeOf);
  const key = wanted.join("\n");
  useEffect(() => {
    if (editor === undefined) return;
    const map = placed.current;
    const keep = new Set(wanted);
    editor.changeViewZones((accessor) => {
      for (const [at, one] of [...map]) {
        if (keep.has(at)) continue;
        one.observer.disconnect();
        accessor.removeZone(one.id);
        map.delete(at);
      }
      for (const zone of zones) {
        const at = placeOf(zone);
        if (map.has(at)) continue;
        const dom = editor.getDomNode()!.ownerDocument.createElement("div");
        dom.className = "devhub-view-zone";
        const spec: monaco.editor.IViewZone = {
          afterLineNumber: zone.after,
          heightInPx: 40,
          domNode: dom,
        };
        const id = accessor.addZone(spec);
        // Laid out on the next frame, not in the observer's callback
        // (`layoutOnResize.ts` says why).
        const observer = new ResizeObserver(() => {
          requestAnimationFrame(() => {
            const inner = dom.firstElementChild;
            if (!(inner instanceof HTMLElement)) return;
            const height = Math.ceil(ownBox(inner).height);
            if (height === spec.heightInPx || height === 0) return;
            spec.heightInPx = height;
            editor.changeViewZones((again) => {
              again.layoutZone(id);
            });
          });
        });
        map.set(at, { id, dom, observer });
      }
    });
    drawn((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the zones
  }, [editor, key]);
  useEffect(
    () => () => {
      const map = placed.current;
      for (const one of map.values()) one.observer.disconnect();
      if (editor !== undefined) {
        editor.changeViewZones((accessor) => {
          for (const one of map.values()) accessor.removeZone(one.id);
        });
      }
      map.clear();
    },
    [editor],
  );
  return (
    <>
      {zones.map((zone) => {
        const one = placed.current.get(placeOf(zone));
        if (one === undefined) return null;
        return createPortal(
          <ZoneContent observer={one.observer}>{zone.content}</ZoneContent>,
          one.dom,
          zone.key,
        );
      })}
    </>
  );
}

function ZoneContent({
  observer,
  children,
}: {
  readonly observer: ResizeObserver;
  readonly children: ReactNode;
}) {
  const inner = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = inner.current;
    if (element === null) return;
    observer.observe(element);
    return () => {
      observer.unobserve(element);
    };
  }, [observer]);
  return (
    <div ref={inner} className="devhub-view-zone-content">
      {children}
    </div>
  );
}

function ActionButton({
  action,
  primary,
  onPress,
}: {
  readonly action: Action;
  /** The way on: a composer's submit. */
  readonly primary?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <PageButton
      action={action}
      data-kind={primary === true ? "primary" : undefined}
      onClick={onPress}
    />
  );
}

export function ThreadView({
  page,
  node,
  thread,
}: {
  readonly page: ExtensionPage;
  readonly node: string;
  readonly thread: Thread;
}) {
  return (
    <div className="devhub-view-thread" data-thread={thread.id}>
      {thread.comments.map((comment, index) => (
        <div key={index} className="devhub-view-comment">
          <div className="devhub-view-comment-head">
            <span className="devhub-view-author">{comment.author}</span>
            {comment.time === undefined ? null : (
              <span className="devhub-view-time">{comment.time}</span>
            )}
          </div>
          <MarkdownView node={{ type: "markdown", text: comment.markdown }} />
        </div>
      ))}
      {(thread.actions ?? []).length === 0 ? null : (
        <div className="devhub-view-actions">
          {(thread.actions ?? []).map((action) => (
            <ActionButton
              key={action.name}
              action={action}
              onPress={() => {
                page.act(action.name, { node, row: thread.id });
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * `pending`: the field is to have the keys once it exists. `reveal` scrolls its
 * zone into sight.
 */
export interface ComposerField {
  current: HTMLTextAreaElement | null;
  pending: boolean;
  reveal: () => void;
}

export function revealZone(
  editor: monaco.editor.ICodeEditor,
  after: number,
): void {
  const top = editor.getBottomForLineNumber(after);
  const height = editor.getLayoutInfo().height;
  const scroll = editor.getScrollTop();
  if (top < scroll || top > scroll + height * 0.6) {
    editor.setScrollTop(Math.max(0, top - height / 3));
  }
}

/**
 * The comment being written, its text the page's
 * (`ExtensionPage.writeComment`).
 */
export function ComposerView({
  page,
  region,
  composer,
  focusRef,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly composer: Composer;
  readonly focusRef: ComposerField;
}) {
  const draft = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => page.state.composers.get(region)?.draft.text ?? composer.value,
  );
  const field = useRef<HTMLTextAreaElement | null>(null);
  const latest = useRef(composer);
  latest.current = composer;

  // Keys by a native listener: Monaco's own, on the editor's element, never
  // hear the field's.
  useEffect(() => {
    const element = field.current;
    if (element === null) return;
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      const read = readKey(event, false);
      if (read.kind !== "key") return;
      const now = latest.current;
      if (submitsField(event) || read.key === now.submit.key) {
        event.preventDefault();
        // Held down, it is one submit: a comment is posted once.
        if (!event.repeat) page.endComment(region, "submit");
      } else if (read.key === now.cancel.key) {
        event.preventDefault();
        page.endComment(region, "cancel");
      } else if (isLeaving(event)) {
        event.preventDefault();
        leave(element);
      }
    };
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("keydown", onKey);
    };
  }, [page, region]);

  return (
    <div className="devhub-view-composer" data-composer={composer.id}>
      <textarea
        ref={(element) => {
          field.current = element;
          focusRef.current = element;
          if (element !== null && focusRef.pending) {
            focusRef.pending = false;
            focusRef.reveal();
            focusWhenPlaced(element);
          }
        }}
        className={`mac-field devhub-view-composer-input ${PAGE_INPUT}`}
        data-size="panel"
        value={draft}
        placeholder={composer.placeholder}
        aria-label={composer.placeholder ?? composer.submit.label}
        rows={3}
        onChange={(event) => {
          page.writeComment(region, event.target.value);
        }}
        onBlur={(event) => {
          page.fieldBlurred(windowBlurred(event.currentTarget));
        }}
      />
      <div className="devhub-view-actions">
        <ActionButton
          action={composer.submit}
          primary
          onPress={() => {
            page.endComment(region, "submit");
          }}
        />
        <ActionButton
          action={composer.cancel}
          onPress={() => {
            page.endComment(region, "cancel");
          }}
        />
      </div>
    </div>
  );
}

/**
 * Monaco draws a zone on its next frame, and only in sight: a detached or
 * hidden element takes no focus.
 */
export function focusWhenPlaced(element: HTMLElement, tries = 40): void {
  if (isLaidOut(element)) {
    element.focus();
  } else if (tries > 0) {
    setTimeout(() => {
      focusWhenPlaced(element, tries - 1);
    }, 25);
  }
}

/** The keys go back to the page. */
function leave(element: HTMLElement): void {
  element.blur();
  const back = element.parentElement?.closest<HTMLElement>(".page-host-page");
  back?.focus();
}

function useViewKeys(keys: ViewKeys | undefined): number {
  return useSyncExternalStore(
    (listener) => keys?.subscribe(listener) ?? (() => undefined),
    () => keys?.version ?? 0,
  );
}

/** The view's `/` or `?` line: the one command line, run in this view's engine. */
export function ViewLine({ keys }: { readonly keys: ViewKeys | undefined }) {
  useViewKeys(keys);
  const kind = keys?.line;
  // What had the keys when `/` was typed (the page, the Editor's own field) has
  // them again when the line is left.
  const context = useMemo(() => {
    if (keys === undefined || !isSearchLine(kind)) return undefined;
    return keys.lineContext(kind, keysBack());
  }, [keys, kind]);
  if (keys === undefined) return null;
  if (context === undefined || !isSearchLine(kind)) return null;
  return (
    <CommandLine kind={kind} start="" note={keys.lineNote} context={context} />
  );
}

/**
 * The node's actions this view refuses (taken keys, unknown overrides), said as
 * the page's notice.
 */
export function ViewRefused({
  region,
  keys,
}: {
  /** What its notice is told apart by. */
  readonly region: string;
  readonly keys: ViewKeys | undefined;
}) {
  useViewKeys(keys);
  const refused = keys?.refused() ?? [];
  usePageNotices(
    `view:${region}`,
    refused.length === 0
      ? []
      : [
          {
            key: `view-refused:${region}`,
            level: "error",
            summary:
              "このビューのアクションに割り当てられていないキーがあります。",
            detail: refused.join("; "),
          },
        ],
  );
  return null;
}

/** Made once the theme is known. */
export function useOneEditor({
  page,
  region,
  focused,
  marks,
  lineNumbers,
  lineOf,
  merged,
  compose,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly focused: boolean;
  readonly marks: { readonly current: readonly ViewMark[] };
  readonly lineNumbers: monaco.editor.LineNumbersType;
  /** The line of the text a mark stands on. */
  readonly lineOf: (
    model: monaco.editor.ITextModel,
    mark: ViewMark,
  ) => number | undefined;
  readonly merged?: () => readonly MergedLine[];
  readonly compose?: () => void;
}) {
  const theme = useEditorTheme();
  const host = useRef<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor>();
  const [keys, setKeys] = useActingKeys(focused);
  const decorations = useRef<
    monaco.editor.IEditorDecorationsCollection | undefined
  >(undefined);
  const ready = theme !== undefined;
  useEffect(() => {
    if (!ready || host.current === null) return;
    const model = viewModel("", PLAIN_TEXT);
    const made = monaco.editor.create(host.current, {
      ...viewOptions(theme, lineNumbers, marks.current.length > 0),
      model,
    });
    const hover = hoverMarks(
      made,
      () => marks.current,
      (mark) => lineOf(model, mark),
    );
    const viewKeys = new ViewKeys({
      page,
      region,
      sides: [{ editor: made, ...(merged === undefined ? {} : { merged }) }],
      selectedText: () => selected(made),
      ...(compose === undefined ? {} : { compose }),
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
  return { theme, host, editor, keys, decorations };
}
