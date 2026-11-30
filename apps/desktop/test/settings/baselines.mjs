/**
 * What the page is asked: every label and value pair of the Settings window
 * by their text baselines, measured, not computed from the CSS.
 *
 * - A label's baseline, and that of any text, is where a zero-size
 *   inline-block put at its start sits (its bottom is the baseline of the
 *   line it is on).
 * - A single-line field's or popup's baseline is that of its text, which
 *   Chromium centres in the control's content box: from the font's own
 *   ascent and descent (`measureText`).
 * - A switch has no text: its label is centred on it instead.
 * - Text beside smaller text in one control (a checkbox's label and its
 *   `-u`, a field and its unit, a badge) is measured the same way.
 *
 * Each pair is `{ label, value, delta }`, delta in CSS pixels.
 */
export const MEASURE_BASELINES = `// In-page: every label/value pair of the Settings window, by its text
// baselines. Returns [{ row, label, value, delta }].
(() => {
  const probe = () => {
    const span = document.createElement("span");
    span.style.cssText =
      "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
    return span;
  };
  /** The first-line baseline of an element holding text, by a probe at its start. */
  const textBaseline = (element) => {
    const span = probe();
    element.insertBefore(span, element.firstChild);
    const y = span.getBoundingClientRect().bottom;
    span.remove();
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
  const isControl = (el) =>
    (el.tagName === "INPUT" && !["checkbox", "radio", "color", "range"].includes(el.type)) ||
    el.tagName === "SELECT";
  /** The first text on screen inside \`root\`, and its baseline. */
  const firstText = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (isControl(node)) return { what: \`\${node.tagName.toLowerCase()}\`, y: controlBaseline(node) };
        if (node.tagName === "INPUT" && node.classList.contains("mac-switch")) return { what: "switch", y: null, el: node };
      } else if (node.textContent.trim() !== "") {
        const parent = node.parentElement;
        return { what: node.textContent.trim().slice(0, 24), y: textBaseline(parent) };
      }
    }
    return undefined;
  };
  const out = [];
  for (const row of document.querySelectorAll(".sf-row:not(.sf-row-wide)")) {
    const label = row.querySelector(":scope > .sf-label");
    const value = row.querySelector(":scope > .sf-value");
    if (!label || !value || label.textContent.trim() === "") continue;
    const l = textBaseline(label);
    const v = firstText(value);
    if (!v) continue;
    if (v.what === "switch") {
      const lr = label.getBoundingClientRect();
      const sr = v.el.getBoundingClientRect();
      // A switch has no text: the label is centred on it.
      out.push({ label: label.textContent.trim(), value: "switch (centre)", delta: +(lr.top + lr.height / 2 - (sr.top + sr.height / 2)).toFixed(2) });
      continue;
    }
    out.push({ label: label.textContent.trim(), value: v.what, delta: +(l - v.y).toFixed(2) });
  }
  // Text next to text inside one control: a checkbox's label and its flag.
  for (const code of document.querySelectorAll(".sf-check code, .sf-line > span, .sf-badge")) {
    const parent = code.closest(".sf-check, .sf-line, .sf-value");
    if (!parent) continue;
    const first = firstText(parent);
    if (!first || first.y === null) continue;
    out.push({ label: \`(inside) \${parent.textContent.trim().slice(0, 30)}\`, value: code.textContent.trim().slice(0, 20), delta: +(first.y - textBaseline(code)).toFixed(2) });
  }
  return out;
})();`;
