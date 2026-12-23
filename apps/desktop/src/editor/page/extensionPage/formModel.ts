/**
 * A page's `form`, pure: which field has the keys, whether it is being
 * typed in, and the draft. The keys are as the design's "The page" says:
 * `j`/`k` (and `gg`, `G`) move between the fields; `i`, `a` or `<CR>` enters
 * a text or number field (the view gives its input the keys, as the filter's)
 * and `<Esc>` leaves it, `<CR>` too in a one-line field; a checkbox
 * toggles on `<Space>`, `<CR>` or `i`; a select asks its options in the
 * quick pick; a button presses on `<CR>` or `<Space>`.
 *
 * A change comes back when the person leaves a field with it changed, as
 * `onAction(form.change, { node, field: { id, value } })` — not on each
 * key — and the new value is drawn from then (`shown`) until the part
 * renders again, which is the part's word. A number that is not one (empty
 * or not numeric) is dropped on leaving, with the bell; one outside `min` and
 * `max` is brought inside them.
 */

import { rowMove } from "../rowKeys";
import type {
  ActionItem,
  FormField,
  FormNode,
} from "../../../../../../packages/extension-api/devhub";
import type { PageEffect, PageKey } from "./model";

export type FieldValue = string | number | boolean;

export interface FormState {
  /** The field with the keys (an index into `fields`). */
  readonly focus: number;
  /** The field's input has the keys. */
  readonly editing: boolean;
  /** The text being typed. */
  readonly draft: string;
  /** What the person set, drawn over the part's value until it renders again. */
  readonly shown: ReadonlyMap<string, FieldValue>;
}

export const EMPTY_FORM: FormState = {
  focus: 0,
  editing: false,
  draft: "",
  shown: new Map(),
};

export interface FormStep {
  readonly form: FormState;
  readonly effects: readonly PageEffect[];
  /** The key did nothing. */
  readonly beep?: true;
}

const done = (
  form: FormState,
  effects: readonly PageEffect[] = [],
): FormStep => ({ form, effects });
const beep = (form: FormState): FormStep => ({ form, effects: [], beep: true });

/** A field's value as drawn: the person's until the part renders again. */
export function fieldValue(form: FormState, field: FormField): FieldValue {
  if (field.kind === "button") return "";
  return form.shown.get(field.id) ?? field.value;
}

/** A new tree: what the person set is the part's now; the focus stays on the field's place. */
export function diffForm(
  node: FormNode,
  before: FormState | undefined,
): FormState {
  const was = before ?? EMPTY_FORM;
  const last = Math.max(0, node.fields.length - 1);
  return {
    ...was,
    focus: Math.min(was.focus, last),
    shown: new Map(),
    // A field the part took away cannot go on being typed in.
    editing: was.editing && node.fields[was.focus] !== undefined,
  };
}

/** A select's options asked in the quick pick, the one of `value` marked: choosing one does `effect`. */
export function askOptions(
  select: {
    readonly label: string;
    readonly options: readonly {
      readonly label: string;
      readonly value: string;
    }[];
  },
  value: FieldValue,
  effect: (value: string) => PageEffect,
): PageEffect {
  return {
    type: "ask",
    question: {
      question: select.label,
      choices: select.options.map((option) => ({
        label: option.label,
        ...(option.value === value ? { detail: "現在の値" } : {}),
        effect: effect(option.value),
      })),
    },
  };
}

function itemOf(node: FormNode, field: { id: string; value: FieldValue }) {
  const item: ActionItem = { node: node.id, field };
  return item;
}

function change(
  node: FormNode,
  form: FormState,
  id: string,
  value: FieldValue,
): FormStep {
  const shown = new Map(form.shown);
  shown.set(id, value);
  return done({ ...form, editing: false, shown }, [
    {
      type: "action",
      name: node.change,
      item: itemOf(node, { id, value }),
    },
  ]);
}

/** Press or enter the focused field (`<CR>`). */
function enter(node: FormNode, form: FormState): FormStep {
  const field = node.fields[form.focus];
  if (field === undefined) return beep(form);
  switch (field.kind) {
    case "button":
      return field.disabled === undefined
        ? done(form, [
            { type: "action", name: field.action, item: { node: node.id } },
          ])
        : beep(form);
    case "checkbox":
      return change(
        node,
        form,
        field.id,
        !(fieldValue(form, field) as boolean),
      );
    case "select": {
      const value = fieldValue(form, field);
      return done(form, [
        askOptions(field, value, (chosen) => ({
          type: "action",
          name: node.change,
          item: itemOf(node, { id: field.id, value: chosen }),
        })),
      ]);
    }
    case "text":
    case "number":
      return done(
        { ...form, editing: true, draft: String(fieldValue(form, field)) },
        [{ type: "field" }],
      );
  }
}

/** The keys of a form with no field being typed in. */
export function formKey(
  node: FormNode,
  form: FormState,
  pending: readonly PageKey[],
  count: number | undefined,
  halfPage: number,
): FormStep {
  const move = rowMove(pending, count, {
    length: node.fields.length,
    at: form.focus,
    halfPage,
  });
  if (move !== undefined)
    return move.kind === "beep"
      ? beep(form)
      : done({ ...form, focus: move.to });
  if (pending.length !== 1) return beep(form);
  switch (pending[0]) {
    case "<CR>":
    case "i":
    case "a":
      return enter(node, form);
    case " ": {
      const field = node.fields[form.focus];
      return field?.kind === "checkbox" || field?.kind === "button"
        ? enter(node, form)
        : beep(form);
    }
  }
  return beep(form);
}

/** The input's text, live. */
export function typeInto(form: FormState, text: string): FormState {
  return form.editing ? { ...form, draft: text } : form;
}

/** `<Esc>` (or `<CR>` in a one-line field): leave the field, its change reported. */
export function leaveField(node: FormNode, form: FormState): FormStep {
  const field = node.fields[form.focus];
  const left = { ...form, editing: false };
  if (!form.editing || field === undefined) return done(left);
  if (field.kind === "text") {
    return fieldValue(form, field) === form.draft
      ? done(left)
      : change(node, form, field.id, form.draft);
  }
  if (field.kind === "number") {
    const text = form.draft.trim();
    const parsed = text === "" ? Number.NaN : Number(text);
    if (Number.isNaN(parsed)) return beep(left);
    const low = field.min === undefined ? parsed : Math.max(field.min, parsed);
    const value = field.max === undefined ? low : Math.min(field.max, low);
    return fieldValue(form, field) === value
      ? done(left)
      : change(node, form, field.id, value);
  }
  return done(left);
}

/** A field clicked: it has the keys, and is pressed or entered as `<CR>` does. */
export function clickField(
  node: FormNode,
  form: FormState,
  index: number,
): FormStep {
  if (form.editing && index === form.focus) return done(form);
  return enter(node, { ...form, focus: index });
}
