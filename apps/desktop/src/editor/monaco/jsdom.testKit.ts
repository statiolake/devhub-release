import { drawsNothing, everyCanvas } from "../../shell/grid/canvas.testKit";
import { monaco } from "./load";
import { editorOptions } from "./options";

/**
 * What a Monaco editor reads and jsdom lacks: it draws on a canvas, and
 * measures where a line wraps by its characters' boxes. (What Monaco's services
 * read on import, `CSS.escape` and `matchMedia`, every jsdom file has from
 * `test/sharedPage.ts`.)
 */
export function monacoUnderJsdom(): void {
  // Monaco's overview ruler, its pixel ratio.
  everyCanvas(drawsNothing(CHARACTER));
  // Every character on one row, as wide as Monaco takes one it could not
  // measure: no line wraps, and a column has a place of its own.
  Range.prototype.getClientRects = function (this: Range) {
    const from = charactersBefore(this.startContainer) + this.startOffset;
    const to = charactersBefore(this.endContainer) + this.endOffset;
    const rects = [new DOMRect(from * CHARACTER, 0, (to - from) * CHARACTER)];
    return Object.assign(rects, { item: (index: number) => rects[index]! });
  };
}

/** Monaco's width of a character when it measures none (`readFontInfo`). */
const CHARACTER = 5;

/** The characters of a line drawn before `text`'s span. */
function charactersBefore(text: Node): number {
  let count = 0;
  let span = text.parentElement?.previousSibling;
  for (; span != null; span = span.previousSibling)
    count += span.textContent?.length ?? 0;
  return count;
}

/** An editor on a model of its own, the lines of which do not wrap. */
export function editorUnderJsdom(
  text: string,
  options: monaco.editor.IStandaloneEditorConstructionOptions = {},
  language?: string,
) {
  const host = document.createElement("div");
  document.body.append(host);
  const model = monaco.editor.createModel(text, language);
  const editor = monaco.editor.create(host, {
    ...editorOptions(model),
    // jsdom measures no text: wrapped by Monaco's count.
    wrappingStrategy: "simple",
    wordWrap: "off",
    dimension: { width: 400, height: 200 },
    ...options,
    model,
  });
  return {
    editor,
    model,
    dispose() {
      editor.dispose();
      model.dispose();
      host.remove();
    },
  };
}
