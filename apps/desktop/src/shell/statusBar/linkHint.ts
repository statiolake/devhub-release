/**
 * The status bar's hint for the links of the document
 * (`docs/design-language.md`, "Status bar", the hint): while the pointer is
 * on a link, or the keys are on one, the bar says where it leads. One
 * listener for every link the document draws (a conversation's Markdown,
 * the Editor's preview, the Orchestrator's items, a notice, a card), so no
 * surface wires its own. What is not an element of the document sets the
 * hint itself (`setStatusHint`): a terminal's cells, a browser tab's page.
 *
 * What is shown is the destination, never the link's text: the address the
 * link carries, whole, so a link whose words say one place and whose
 * address is another is seen before the press. A link DevHub follows
 * itself (a file opened in the Editor) says its destination in
 * `data-destination`.
 */

import { KEYS, POINTER } from "./hintSource";
import { setStatusHint } from "./registry";
import { spelledAddress } from "../../model/outsideLinks";

/** Where the link `target` is in leads, if it is in one. */
export function linkDestination(
  target: EventTarget | null,
): string | undefined {
  if (!(target instanceof Element)) return undefined;
  const link = target.closest("[data-destination], a[href]");
  if (link === null) return undefined;
  const said = link.getAttribute("data-destination");
  if (said !== null) return said === "" ? undefined : said;
  const href = link.getAttribute("href") ?? "";
  // `#…`: a link DevHub follows itself, or a place in this page.
  if (href === "" || href.startsWith("#")) return undefined;
  // An address is shown as the system would take it (its host in ASCII);
  // anything else as it is written, never against this page's own address.
  return spelledAddress(href);
}

/** As much of a destination's end as stays when its middle is cut. */
const TAIL = 20;

/**
 * A destination in three parts: `lead` and `tail` are never cut, `middle`
 * gives way with an ellipsis. For an address the lead is its scheme and
 * host; for anything else (a path) there is none and the end stays.
 */
export function hintParts(destination: string): {
  readonly lead: string;
  readonly middle: string;
  readonly tail: string;
} {
  let lead = "";
  if (URL.canParse(destination)) {
    const url = new URL(destination);
    const origin = `${url.protocol}//${url.host}`;
    if (url.host !== "" && destination.startsWith(origin)) lead = origin;
  }
  const rest = destination.slice(lead.length);
  if (rest.length <= 2 * TAIL) return { lead, middle: rest, tail: "" };
  return { lead, middle: rest.slice(0, -TAIL), tail: rest.slice(-TAIL) };
}

/** The document's links say where they lead in the status bar. */
export function installLinkHint(doc: Document): void {
  doc.addEventListener("mouseover", (event) => {
    setStatusHint(POINTER, linkDestination(event.target));
  });
  doc.documentElement.addEventListener("mouseleave", () => {
    setStatusHint(POINTER, undefined);
  });
  // The keys on a link (Tab, not a press: a pressed link keeps the focus
  // after the pointer has left it).
  doc.addEventListener("focusin", (event) => {
    setStatusHint(
      KEYS,
      event.target instanceof Element && event.target.matches(":focus-visible")
        ? linkDestination(event.target)
        : undefined,
    );
  });
  doc.addEventListener("focusout", () => {
    setStatusHint(KEYS, undefined);
  });
}
