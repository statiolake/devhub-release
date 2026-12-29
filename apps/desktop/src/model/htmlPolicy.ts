/**
 * A page's HTML given a policy of DevHub's own (`shell/conversation/HtmlPreview.tsx`,
 * `main/shell/slideExport.ts`): first in the document, right after its
 * doctype, so nothing the page says can load before it is in force.
 */

/** `html` as its doctype, with what may stand before it, and the rest. No doctype is an empty one. */
export function doctypeApart(
  html: string,
): readonly [doctype: string, rest: string] {
  const doctype = /^\s*<!doctype[^>]*>/iu.exec(html)?.[0] ?? "";
  return [doctype, html.slice(doctype.length)];
}

/** `html` under the policy `csp`, then `head`, then the rest of it unchanged. */
export function underPolicy(html: string, csp: string, head = ""): string {
  const [doctype, rest] = doctypeApart(html);
  const policy = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  return `${doctype || "<!doctype html>"}${policy}${head}${rest}`;
}
