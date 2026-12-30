/**
 * A page's `form`, pure: which field has the keys, whether it is being typed
 * in, and the draft (`docs/extensions.md`, "Splits, forms and tables").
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
import { actionOf } from "./activation";
import { draftOf, rendered, said, typed, unsaid, type Draft } from "./draft";
import type { Key } from "../../core/types";
import type { PageEffect, StepOutcome } from "./model";

export interface FormState {
  /** The field with the keys, an index into `fields`. */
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

export function fieldValue(form: FormState, field: FormField): FieldValue {
  if (field.kind === "button") return "";
  return form.shown.get(field.id) ?? field.value;
}

const nameOf = (field: FormField): string =>
  field.kind === "button" ? `button:${field.action}` : `field:${field.id}`;

/** The field, where it is one that is typed in. */
export const typedIn = (field: FormField | undefined) =>
  field?.kind === "text" || field?.kind === "number" ? field : undefined;

/**
 * What the person set is the part's now. The focus and what is being typed stay
 * with their field, and the focus of one that is gone with its place.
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

/** Undefined while it is disabled. */
export function buttonEffect(
  node: { readonly id?: string },
  button: Pick<PressButton, "action" | "disabled">,
): PageEffect | undefined {
  return button.disabled === undefined
    ? actionOf(button.action, itemOf(node))
    : undefined;
}

export function chosenLabel(
  options: readonly FormOption[],
  value: FieldValue,
): string {
  return (
    options.find((option) => option.value === value)?.label ?? String(value)
  );
}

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
    actionOf(node.change, itemOf(node, { id, value })),
  ]);
}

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
        askOptions(field, value, (chosen) =>
          actionOf(node.change, itemOf(node, { id: field.id, value: chosen })),
        ),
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

/** With no field being typed in. */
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

export function typeInto(form: FormState, text: string): FormState {
  return form.draft === undefined
    ? form
    : { ...form, draft: typed(form.draft, text) };
}

/** Undefined for a number field's text that is no number. */
function valueIn(field: FormField, text: string): FieldValue | undefined {
  if (field.kind !== "number") return text;
  const parsed = numberTyped(text);
  if (Number.isNaN(parsed)) return undefined;
  return clamp(parsed, field.min ?? -Infinity, field.max ?? Infinity);
}

/** The field is still being typed in after it. */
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

export function leaveField(node: FormNode, form: FormState): FormStep {
  const told = tellField(node, form);
  return { ...told, form: { ...told.form, draft: undefined } };
}

export function clickField(
  node: FormNode,
  form: FormState,
  index: number,
): FormStep {
  return enter(node, { ...form, focus: index });
}
