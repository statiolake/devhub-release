/**
 * The parts that are elements (`docs/extensions.md`, "The UI parts"): a
 * state's mark, a wait, nothing to show, a failure, a splitter. Each is
 * light DOM, so the frame's sheet and the frame's own reach it, and each is
 * set by its attributes, so any framework or none may draw it.
 *
 * What an element says that cannot be is said where the frame's errors are
 * (an unknown state): thrown in its own task, so the page's notice has it.
 */

import { followSash } from "../shell/window/pointerDrag";
import { MORE, WORDS, type Templates } from "./templatesData";

declare const __DEVHUB_PART_TEMPLATES__: Templates;
const TEMPLATES = __DEVHUB_PART_TEMPLATES__;

function made(html: string): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.firstElementChild as HTMLElement;
}

/** Said as an error of the frame's, without stopping what was being drawn. */
function wrong(message: string): void {
  reportError(new Error(message));
}

/**
 * `<dh-status status="working" word="…" why="…" worded>`: a state's mark.
 * The word is its name and its tooltip, and is drawn when `worded`. A state
 * that changes turns in the mark's box, as in DevHub (`StatusMark.tsx`).
 */
class StatusElement extends HTMLElement {
  static readonly observedAttributes = ["status", "word", "why", "worded"];
  #shown: string | undefined;

  connectedCallback(): void {
    this.#draw();
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.#draw();
  }

  #draw(): void {
    const status = this.getAttribute("status") ?? "unknown";
    const template = TEMPLATES.status[status];
    if (template === undefined) {
      wrong(
        `<dh-status status="${status}">: 知らない状態です。使える状態: ${Object.keys(TEMPLATES.status).join(", ")}`,
      );
      return;
    }
    const mark = made(template.html);
    const word = this.getAttribute("word") ?? template.word;
    const why = this.getAttribute("why");
    const whole = why === null ? word : `${word}: ${why}`;
    mark.setAttribute("aria-label", whole);
    mark.title = whole;
    const said = mark.querySelector(".mac-status-word");
    if (this.hasAttribute("worded")) said?.replaceChildren(word);
    else said?.remove();
    const was =
      this.#shown !== undefined && this.#shown !== status
        ? this.querySelector(".mac-status-mark:not(.mac-status-was)")
        : null;
    if (was !== null) {
      // The old mark fades out over the new one fading in.
      mark.querySelector(".mac-status-mark")?.setAttribute("data-turned", "");
      was.removeAttribute("data-turned");
      was.classList.add("mac-status-was");
      was.addEventListener("animationend", () => {
        was.remove();
      });
      mark.querySelector(".mac-status-marks")?.append(was);
    }
    this.#shown = status;
    this.replaceChildren(mark);
  }
}

/**
 * `<dh-wait label="差分を読み込み中…">` (`line`: beside other words): the one
 * wait. It says nothing until it has lasted a moment.
 */
class WaitElement extends HTMLElement {
  static readonly observedAttributes = ["label", "line"];

  connectedCallback(): void {
    this.#draw();
  }

  attributeChangedCallback(name: string): void {
    if (!this.isConnected) return;
    const words = this.querySelector("[data-words]");
    // The words alone change: the wait does not start again.
    if (name === "label" && words !== null)
      words.textContent = this.getAttribute("label");
    else this.#draw();
  }

  #draw(): void {
    const wait = made(
      this.hasAttribute("line") ? TEMPLATES.waitLine : TEMPLATES.wait,
    );
    fill(wait, WORDS, this.getAttribute("label") ?? "");
    this.replaceChildren(wait);
  }
}

/** Puts the words where the template has `mark`; none: takes that line out. */
function fill(root: Element, mark: string, words: string | null): void {
  for (const one of root.querySelectorAll("*")) {
    if (one.childElementCount > 0 || one.textContent !== mark) continue;
    if (words === null || words === "") one.remove();
    else {
      one.textContent = words;
      one.setAttribute("data-words", "");
    }
  }
}

/**
 * `<dh-empty heading="…" message="…">` and `<dh-failure …>`: what an area
 * says when it has nothing to show, or could not have it. What the frame
 * puts in it (a `dh-answers` with at most one primary button and one quiet)
 * stays under the words, the frame's own.
 */
class StateElement extends HTMLElement {
  static readonly observedAttributes = ["heading", "message"];
  #own: Element[] = [];

  protected template(): string {
    return TEMPLATES.empty;
  }

  connectedCallback(): void {
    this.#draw();
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.#draw();
  }

  #draw(): void {
    const state = made(this.template());
    fill(state, WORDS, this.getAttribute("heading") ?? "");
    fill(state, MORE, this.getAttribute("message"));
    // The element is the state's own box; its children, ours before theirs.
    this.classList.add(...state.classList);
    for (const { name, value } of state.attributes)
      if (name !== "class") this.setAttribute(name, value);
    for (const one of this.#own) one.remove();
    this.#own = [...state.children];
    this.prepend(...this.#own);
  }
}

class FailureElement extends StateElement {
  protected override template(): string {
    return TEMPLATES.failure;
  }
}

/** One step of a splitter by a key, in pixels. */
const STEP = 16;

/**
 * `<dh-splitter for="tree" min="180" max="480">`: what is dragged to
 * resize the area named by `for`, which stands before it (or after it, with
 * `end`). `axis="column"` lies between areas one over the other. The keys
 * are the arrows across it. The size is the area's `flex-basis` in pixels;
 * `dh-resize` (`detail.size`) says each size the person left it at, for the
 * extension to keep.
 */
class SplitterElement extends HTMLElement {
  static readonly observedAttributes = ["axis"];
  #giveUp: (() => void) | undefined;

  connectedCallback(): void {
    this.classList.add("mac-sash");
    this.setAttribute("role", "separator");
    if (!this.hasAttribute("tabindex")) this.tabIndex = 0;
    this.#lie();
    this.addEventListener("pointerdown", this.#press);
    this.addEventListener("keydown", this.#key);
  }

  disconnectedCallback(): void {
    this.#giveUp?.();
    this.removeEventListener("pointerdown", this.#press);
    this.removeEventListener("keydown", this.#key);
  }

  attributeChangedCallback(): void {
    this.#lie();
  }

  #lie(): void {
    const axis = this.#axis();
    this.dataset["axis"] = axis;
    this.setAttribute(
      "aria-orientation",
      axis === "row" ? "vertical" : "horizontal",
    );
  }

  #axis(): "row" | "column" {
    return this.getAttribute("axis") === "column" ? "column" : "row";
  }

  #area(): HTMLElement | undefined {
    const id = this.getAttribute("for") ?? "";
    const area = this.ownerDocument.getElementById(id);
    if (area === null)
      wrong(
        `<dh-splitter for="${id}">: この id の要素がありません。大きさを変える領域の id を for に書いてください。`,
      );
    return area ?? undefined;
  }

  #sizeOf(area: HTMLElement): number {
    const box = area.getBoundingClientRect();
    return this.#axis() === "row" ? box.width : box.height;
  }

  #resize(area: HTMLElement, wanted: number): void {
    // Whatever the attributes allow, the other side keeps some room.
    const room = this.parentElement?.getBoundingClientRect();
    const whole =
      room === undefined
        ? Number.POSITIVE_INFINITY
        : this.#axis() === "row"
          ? room.width
          : room.height;
    const min = Number(this.getAttribute("min") ?? 120);
    const max = Math.min(
      Number(this.getAttribute("max") ?? Number.POSITIVE_INFINITY),
      Math.max(min, whole - 120),
    );
    const size = Math.round(Math.max(min, Math.min(max, wanted)));
    area.style.flex = `0 0 ${String(size)}px`;
    this.setAttribute("aria-valuenow", String(size));
  }

  #left(area: HTMLElement): void {
    this.dispatchEvent(
      new CustomEvent("dh-resize", {
        bubbles: true,
        detail: { size: Math.round(this.#sizeOf(area)) },
      }),
    );
  }

  readonly #press = (event: PointerEvent): void => {
    if (event.button !== 0 || this.#giveUp !== undefined) return;
    const area = this.#area();
    if (area === undefined) return;
    // A press on it never moves the keys.
    event.preventDefault();
    const size = this.#sizeOf(area);
    const was = area.style.flex;
    const way = this.hasAttribute("end") ? -1 : 1;
    this.dataset["dragging"] = "";
    this.#giveUp = followSash(event, {
      on: this,
      axis: this.#axis(),
      moved: (by) => {
        this.#resize(area, size + by * way);
      },
      ended: ({ moved, kept }) => {
        this.#giveUp = undefined;
        delete this.dataset["dragging"];
        if (!moved) return;
        if (kept) this.#left(area);
        else area.style.flex = was;
      },
    });
  };

  readonly #key = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.metaKey || event.altKey) return;
    const [less, more] =
      this.#axis() === "row"
        ? ["ArrowLeft", "ArrowRight"]
        : ["ArrowUp", "ArrowDown"];
    const by = event.key === more ? STEP : event.key === less ? -STEP : 0;
    if (by === 0) return;
    const area = this.#area();
    if (area === undefined) return;
    event.preventDefault();
    this.#resize(
      area,
      this.#sizeOf(area) + (this.hasAttribute("end") ? -by : by),
    );
    this.#left(area);
  };
}

export function defineElements(): void {
  customElements.define("dh-status", StatusElement);
  customElements.define("dh-wait", WaitElement);
  customElements.define("dh-empty", StateElement);
  customElements.define("dh-failure", FailureElement);
  customElements.define("dh-splitter", SplitterElement);
}
