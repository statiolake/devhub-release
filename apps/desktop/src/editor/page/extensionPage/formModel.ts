/**
 * A page's `form`, pure: which field has the keys, whether it is being
 * typed in, and the draft. The keys are as the design's "The page" says:
 * `j`/`k` (and `gg`, `G`) move between the fields; `i`, `a` or `<CR>` enters
 * a text or number field (the view gives its input the keys, as the filter's)
 * and `<Esc>` leaves it, `<CR>` too in a one-line field; a checkbox
 * toggles on `<Space>`, `<CR>` or `i`; a select asks its options in the
 * quick pick; a button presses on `<CR>` or `<Space>`.
 *
 * A change comes back when the person leaves a field with it changed, by
 * whatever they do next (`tellWritten`, `model.ts`), as
 * `onAction(form.change, { node, field: { id, value } })` — not on each
 * key — and the new value is drawn from then (`shown`) until the part
 * renders again, which is the part's word. A number that is not one (empty
 * or not numeric) is dropped on leaving, with the bell; one outside `min` and
 * `max` is brought inside them.
 */

import type { FormOption } from "../../../model/elicitationForm";
import { clamp } from "../../../model/clamp";
import { numberTyped } from "../../../model/numberTyped";
import type { FieldValue } from "../../../../../../packages/extension-api/std/pages/form";
import { actOf, rowMove, type KeyRow } from "../rowKeys";
import type {
  ActionItem,
  FormField,
  FormNode,
} from "../../../../../../packages/extension-api/devhub";
import { draftOf, rendered, said, typed, unsaid, type Draft } from "./draft";
import type { Key } from "../../core/types";
import type { PageEffect, StepOutcome } from "./model";

export interface FormState {
  /** The field with the keys (an index into `fields`). */
  readonly focus: number;
  /** What is being typed in that field: its input has the keys. */
  readonly draft: Draft | undefined;
  /** What the person set, drawn over the part's value until it renders again. */
  readonly shown: ReadonlyMap<string, FieldValue>;
}

export const EMPTY_FORM: FormState = {
  focus: 0,
  draft: undefined,
  shown: new Map(),
};

export interface FormStep extends StepOutcome {
  readonly form: FormState;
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

const nameOf = (field: FormField): string =>
  field.kind === "button" ? `button:${field.action}` : `field:${field.id}`;

/** The field where it is one that is typed in. */
export const typedIn = (field: FormField | undefined) =>
  field?.kind === "text" || field?.kind === "number" ? field : undefined;

/**
 * A new tree: what the person set is the part's now; the focus and what is
 * being typed stay with their field, and the focus of one that is gone with
 * its place.
 */
export function diffForm(
  node: FormNode,
  before: FormState | undefined,
  previous: FormNode | undefined,
): FormState {
  const was = before ?? EMPTY_FORM;
  const field = previous?.fields[was.focus];
  const at =
    field === undefined
      ? -1
      : node.fields.findIndex((one) => nameOf(one) === nameOf(field));
  const then = typedIn(field);
  const now = typedIn(node.fields[at]);
  return {
    focus:
      at >= 0 ? at : clamp(was.focus, 0, Math.max(0, node.fields.length - 1)),
    shown: new Map(),
    // A field the part took away cannot go on being typed in.
    draft:
      was.draft === undefined || then === undefined || now === undefined
        ? undefined
        : rendered(was.draft, String(then.value), String(now.value)),
  };
}

/** A form's button or a strip's. */
export type PressButton = Extract<FormField, { readonly kind: "button" }>;

/** What a button does, a form's or a strip's: its action, or nothing while it is disabled. */
export function buttonEffect(
  node: { readonly id?: string },
  button: Pick<PressButton, "action" | "disabled">,
): PageEffect | undefined {
  return button.disabled === undefined
    ? { type: "action", name: button.action, item: itemOf(node) }
    : undefined;
}

/** What a select says it is at: the label of the option of `value`. */
export function chosenLabel(
  options: readonly FormOption[],
  value: FieldValue,
): string {
  return (
    options.find((option) => option.value === value)?.label ?? String(value)
  );
}

/** A select's options asked in the quick pick, the one of `value` marked: choosing one does `effect`. */
export function askOptions(
  select: Pick<
    Extract<FormField, { readonly kind: "select" }>,
    "label" | "options"
  >,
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

/** What an action of `node` acts on: the node, and the field that was set. */
export function itemOf(
  node: { readonly id?: string },
  field?: ActionItem["field"],
): ActionItem {
  return { node: node.id, ...(field === undefined ? {} : { field }) };
}

function change(
  node: FormNode,
  form: FormState,
  id: string,
  value: FieldValue,
): FormStep {
  const shown = new Map(form.shown);
  shown.set(id, value);
  return done({ ...form, shown }, [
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
    case "button": {
      const effect = buttonEffect(node, field);
      return effect === undefined ? beep(form) : done(form, [effect]);
    }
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
        { ...form, draft: draftOf(String(fieldValue(form, field))) },
        [{ type: "field" }],
      );
  }
}

export const FORM_KEYS = [
  {
    act: "enter",
    keys: ["<CR>", "i", "a"],
    label: "フィールドに入る・押す",
  },
  {
    act: "press",
    keys: ["<Space>"],
    label: "チェックボックスとボタンを押す",
  },
] as const satisfies readonly KeyRow[];

/** The keys of a form with no field being typed in. */
export function formKey(
  node: FormNode,
  form: FormState,
  pending: readonly Key[],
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
  switch (actOf<(typeof FORM_KEYS)[number]["act"]>(FORM_KEYS, pending)) {
    case "enter":
      return enter(node, form);
    case "press": {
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
  return form.draft === undefined
    ? form
    : { ...form, draft: typed(form.draft, text) };
}

/** `text` as the field's value; none when it is not one (a number that is no number). */
function valueIn(field: FormField, text: string): FieldValue | undefined {
  if (field.kind !== "number") return text;
  const parsed = numberTyped(text);
  if (Number.isNaN(parsed)) return undefined;
  return clamp(parsed, field.min ?? -Infinity, field.max ?? Infinity);
}

/** What is typed so far reported, the field still being typed in. */
export function tellField(node: FormNode, form: FormState): FormStep {
  const field = node.fields[form.focus];
  if (form.draft === undefined || field === undefined || !unsaid(form.draft))
    return done(form);
  const value = valueIn(field, form.draft.text);
  if (value === undefined) return beep(form);
  const told = { ...form, draft: said(form.draft) };
  return field.kind === "button" || fieldValue(form, field) === value
    ? done(told)
    : change(node, told, field.id, value);
}

/** The field left, its change reported. */
export function leaveField(node: FormNode, form: FormState): FormStep {
  const told = tellField(node, form);
  return { ...told, form: { ...told.form, draft: undefined } };
}

/** A field clicked: it has the keys, and is pressed or entered as `<CR>` does. */
export function clickField(
  node: FormNode,
  form: FormState,
  index: number,
): FormStep {
  return enter(node, { ...form, focus: index });
}
