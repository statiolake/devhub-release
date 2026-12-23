/**
 * What the page is asked: every row of the Settings window against the row
 * the design language states (`docs/design-language.md`, Settings: "a
 * setting is a line: its name, a sentence under it at `--text-small` where
 * it adds something, its control at the line's end; lines parted by soft
 * dividers", and `settings.css`: a control never takes more than two thirds
 * of the line; what is said there, not a control, has its first line on the
 * name's; a field of many lines, and a row with no name, take the line
 * whole). Measured from the boxes on screen, not computed from the CSS.
 *
 * The answer is `{ lines, whole, nameless, facts }`: how many rows of each
 * kind were seen, and one fact per rule per row, `{ row, rule, off }`, `off`
 * being how far in CSS pixels the row is from the rule (0 when it keeps it).
 *
 * - A text's baseline is where a zero-size inline-block put before it, on
 *   its line, sits (its bottom is the baseline of the line it is on).
 * - A single-line field's or popup's baseline is that of its text, which
 *   Chromium centres in the control's content box: from the font's own
 *   ascent and descent (`measureText`).
 * - Text beside smaller text in one control (a checkbox's label and its
 *   flag, a field and its unit, a badge) is measured the same way.
 */
export const MEASURE_ROWS = `(() => {
  const probe = () => {
    const span = document.createElement("span");
    span.style.cssText =
      "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
    return span;
  };
  /**
   * The baseline of the first text an element holds: of a probe put before
   * that text, in a wrapper of its own so that the two are on one line
   * whatever lays the element's children out (a button centres its
   * children; a probe beside the text there would not be on its line).
   */
  const textBaseline = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && text.textContent.trim() === "") text = walker.nextNode();
    if (!text) return NaN;
    const wrapper = document.createElement("span");
    const span = probe();
    text.replaceWith(wrapper);
    wrapper.append(span, text);
    const y = span.getBoundingClientRect().bottom;
    wrapper.replaceWith(text);
    return y;
  };
  const metrics = (style) => {
    const canvas = document.createElement("canvas").getContext("2d");
    canvas.font = \`\${style.fontStyle} \${style.fontWeight} \${style.fontSize} \${style.fontFamily}\`;
    const m = canvas.measureText("Hg");
    return { ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent };
  };
  /** A single-line control's text baseline: its text is centred in its content box. */
  const controlBaseline = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const top = rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
    const height =
      rect.height -
      parseFloat(style.borderTopWidth) -
      parseFloat(style.borderBottomWidth) -
      parseFloat(style.paddingTop) -
      parseFloat(style.paddingBottom);
    const { ascent, descent } = metrics(style);
    const line = style.lineHeight === "normal" ? ascent + descent : parseFloat(style.lineHeight);
    return top + (height - line) / 2 + (line - (ascent + descent)) / 2 + ascent;
  };
  /** The baseline of the first line of an element's text, however it wraps. */
  const firstBaseline = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const line = [...range.getClientRects()].find((rect) => rect.width > 0);
    const { ascent, descent } = metrics(getComputedStyle(el));
    return line.top + (line.height - (ascent + descent)) / 2 + ascent;
  };
  const isControl = (el) =>
    (el.tagName === "INPUT" && !["checkbox", "radio", "color", "range"].includes(el.type)) ||
    el.tagName === "SELECT";
  /** The first text on screen inside \`root\`: what holds it, and its baseline. */
  const firstText = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (isControl(node)) return { what: node.tagName.toLowerCase(), y: controlBaseline(node), el: node };
        if (node.tagName === "INPUT") return undefined;
      } else if (node.textContent.trim() !== "") {
        const parent = node.parentElement;
        return { what: node.textContent.trim().slice(0, 24), y: textBaseline(parent), el: parent };
      }
    }
    return undefined;
  };
  /** A token's value as the page resolves it, read off a probe that uses it. */
  const token = (property, name) => {
    const div = document.createElement("div");
    div.style.cssText = \`position:absolute;visibility:hidden;\${property}:var(\${name})\`;
    document.body.append(div);
    const value = getComputedStyle(div).getPropertyValue(property);
    div.remove();
    return value;
  };
  const textSmall = parseFloat(token("font-size", "--text-small"));
  const hairline = parseFloat(token("width", "--hairline"));
  const lineSoft = token("color", "--line-soft");
  /** The box an element's children are laid out in, across. */
  const content = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
    };
  };
  const centre = (rect) => rect.top + rect.height / 2;
  const shown = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const facts = [];
  let lines = 0;
  let whole = 0;
  let nameless = 0;
  for (const row of document.querySelectorAll(".sf-row:not(.sf-row-wide)")) {
    if (!shown(row)) continue;
    const name = row.querySelector(":scope > .sf-name");
    const value = row.querySelector(":scope > .sf-value");
    if (!value) continue;
    const label = name?.querySelector(":scope > .sf-label") ?? null;
    const help = name?.querySelector(":scope > .sf-help") ?? null;
    const called = (label ?? help ?? value).textContent.trim().slice(0, 30);
    const fact = (rule, off) => facts.push({ row: called, rule, off: +off.toFixed(2) });
    const line = content(row);
    const box = row.parentElement.closest(".sf-box");
    const v = value.getBoundingClientRect();

    if (box && !row.parentElement.closest(".sf-row")) {
      const inset = content(box);
      fact("the line starts on its group's inset", line.left - inset.left);
      fact("the line ends on its group's inset", inset.right - line.right);
    }
    const before = row.previousElementSibling;
    if (before?.classList.contains("sf-row")) {
      const style = getComputedStyle(row);
      fact("a hairline parts the line from the one above", parseFloat(style.borderTopWidth) - hairline);
      fact("the line that parts two rows is the soft one", style.borderTopColor === lineSoft && style.borderTopStyle === "solid" ? 0 : 1);
    }

    if (!name) {
      nameless += 1;
      fact("a row with no name starts its control at the line's start", v.left - line.left);
      fact("a row with no name takes the line whole", line.right - v.right);
      continue;
    }
    const n = name.getBoundingClientRect();
    fact("the name starts at the line's start", n.left - line.left);
    if (label && help) {
      const l = label.getBoundingClientRect();
      const h = help.getBoundingClientRect();
      fact("the sentence is under the name", Math.max(0, l.bottom - h.top));
      fact("the sentence starts where the name starts", h.left - l.left);
      fact("the sentence is at --text-small", parseFloat(getComputedStyle(help).fontSize) - textSmall);
    }

    const area = value.querySelector("textarea");
    if (area) {
      whole += 1;
      const a = area.getBoundingClientRect();
      fact("a field of many lines is under the name", Math.max(0, n.bottom - v.top));
      fact("a field of many lines starts at the line's start", a.left - line.left);
      fact("a field of many lines ends at the line's end", line.right - a.right);
      continue;
    }

    lines += 1;
    fact("the control ends at the line's end", line.right - v.right);
    const inside = [...value.children].filter(shown).map((child) => child.getBoundingClientRect().right);
    if (inside.length > 0) fact("what the control holds ends at the line's end", v.right - Math.max(...inside));
    // What is said, not a control, can wrap: its first line is on the name's.
    const said = value.querySelector(".sf-fact");
    if (said) fact("what is said has its first line on the name's baseline", firstBaseline(label ?? help) - firstBaseline(said));
    else fact("the name and the control share one centre line", centre(n) - centre(v));
    fact("the name ends before the control starts", Math.max(0, n.right - v.left));
    fact("the control takes at most two thirds of the line", Math.max(0, v.width - ((line.right - line.left) * 2) / 3));
    // On one centre line, a name alone on one line and a control of one
    // line in the same size of text share a baseline too.
    const first = label && !help && !said ? firstText(value) : undefined;
    const oneLine = (element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size === 1;
    };
    if (
      first &&
      oneLine(label) &&
      Math.abs(centre(first.el.getBoundingClientRect()) - centre(v)) <= 0.5 &&
      getComputedStyle(first.el).fontSize === getComputedStyle(label).fontSize
    )
      fact(\`the name and “\${first.what}” in the same size share a baseline\`, textBaseline(label) - first.y);
  }
  // Text next to text inside one control: a checkbox's label and its flag.
  for (const code of document.querySelectorAll(".sf-check code, .sf-line > span, .sf-badge")) {
    const parent = code.closest(".sf-check, .sf-line, .sf-value");
    if (!parent || !shown(code)) continue;
    const first = firstText(parent);
    if (!first) continue;
    facts.push({
      row: \`(inside) \${parent.textContent.trim().slice(0, 30)}\`,
      rule: \`text beside “\${code.textContent.trim().slice(0, 20)}” shares its baseline\`,
      off: +(first.y - textBaseline(code)).toFixed(2),
    });
  }
  return { lines, whole, nameless, facts };
})();`;
