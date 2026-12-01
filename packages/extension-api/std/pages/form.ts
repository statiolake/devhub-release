import type { ActionItem, FormField, FormNode } from "../../devhub.js";

export type FieldValue = string | number | boolean;
export type Values = Readonly<Record<string, FieldValue>>;

/** The message of a value that is wrong, else `undefined`; `values` are all the form's. */
export type Check<V> = (value: V, values: Values) => string | undefined;

export type FieldSpec =
  | (Omit<Extract<FormField, { kind: "text" }>, "error"> & {
      readonly required?: boolean;
      readonly validate?: Check<string>;
    })
  | (Omit<Extract<FormField, { kind: "number" }>, "error"> & {
      readonly validate?: Check<number>;
    })
  | (Omit<Extract<FormField, { kind: "select" }>, "error"> & {
      readonly validate?: Check<string>;
    })
  | Extract<FormField, { kind: "checkbox" }>
  | Extract<FormField, { kind: "button" }>;

export interface FormModelOptions {
  readonly id: string;
  /** The `change` action's name (`FormNode.change`). */
  readonly change: string;
  readonly fields: readonly FieldSpec[];
}

export type Submit =
  | { readonly ok: true; readonly values: Values }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

/**
 * A `form` node's model: values, validation and dirty state. A field's
 * error is drawn once it was changed, or after `submit` failed; `errors`
 * answers every error at any time. Built-in checks: `required` text is not
 * empty, a number is within `min` and `max`; then the field's `validate`.
 */
export interface FormModel {
  values(): Values;
  value(id: string): FieldValue;
  /** Sets a field; a button, an unknown field, a value of the wrong type or a select's value that is no option is an error. */
  set(id: string, value: FieldValue): void;
  /** Takes `onAction`'s field change; an item with no field is an error. */
  apply(item: ActionItem): void;
  /** Every current error by field id (an empty record when valid). */
  errors(): Readonly<Record<string, string>>;
  readonly valid: boolean;
  /** Any value differs from the clean one. */
  readonly dirty: boolean;
  dirtyFields(): readonly string[];
  /** The current values become the clean ones. */
  markClean(): void;
  /** Replaces values (those named) and makes the result clean. */
  load(values: Partial<Record<string, FieldValue>>): void;
  /** Back to the clean values. */
  reset(): void;
  /** The values when valid; else the errors, all drawn from now on. */
  submit(): Submit;
  render(): FormNode;
}

type Input = Exclude<FieldSpec, { kind: "button" }>;

export function formModel(options: FormModelOptions): FormModel {
  const specs = new Map<string, Input>();
  const initial: Record<string, FieldValue> = {};
  for (const spec of options.fields) {
    if (spec.kind === "button") continue;
    if (specs.has(spec.id)) throw new Error(`duplicate field "${spec.id}"`);
    specs.set(spec.id, spec);
    initial[spec.id] = check(spec, spec.value);
  }
  let clean: Record<string, FieldValue> = { ...initial };
  let current: Record<string, FieldValue> = { ...initial };
  const touched = new Set<string>();
  let revealed = false;

  function spec(id: string): Input {
    const found = specs.get(id);
    if (found === undefined) throw new Error(`no field "${id}"`);
    return found;
  }

  function errorOf(field: Input): string | undefined {
    const value = current[field.id];
    if (value === undefined) throw new Error(`no value for "${field.id}"`);
    if (field.kind === "text" && field.required === true && value === "") {
      return `${field.label} is required`;
    }
    if (field.kind === "number") {
      const n = value as number;
      if (Number.isNaN(n)) return `${field.label} is not a number`;
      if (field.min !== undefined && n < field.min) {
        return `${field.label} must be at least ${field.min}`;
      }
      if (field.max !== undefined && n > field.max) {
        return `${field.label} must be at most ${field.max}`;
      }
    }
    if (
      field.kind === "text" ||
      field.kind === "number" ||
      field.kind === "select"
    ) {
      return (field.validate as Check<FieldValue> | undefined)?.(
        value,
        current,
      );
    }
    return undefined;
  }

  function errors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const field of specs.values()) {
      const message = errorOf(field);
      if (message !== undefined) out[field.id] = message;
    }
    return out;
  }

  const dirtyFields = () =>
    [...specs.keys()].filter((id) => current[id] !== clean[id]);

  return {
    values: () => ({ ...current }),
    value(id) {
      spec(id);
      return current[id] as FieldValue;
    },
    set(id, value) {
      current[id] = check(spec(id), value);
      touched.add(id);
    },
    apply(item) {
      if (item.field === undefined) {
        throw new Error("the action carries no field change");
      }
      this.set(item.field.id, item.field.value);
    },
    errors,
    get valid() {
      return Object.keys(errors()).length === 0;
    },
    get dirty() {
      return dirtyFields().length > 0;
    },
    dirtyFields,
    markClean() {
      clean = { ...current };
    },
    load(values) {
      for (const [id, value] of Object.entries(values)) {
        if (value === undefined) throw new Error(`no value for "${id}"`);
        current[id] = check(spec(id), value);
      }
      clean = { ...current };
      touched.clear();
      revealed = false;
    },
    reset() {
      current = { ...clean };
      touched.clear();
      revealed = false;
    },
    submit() {
      const found = errors();
      if (Object.keys(found).length === 0)
        return { ok: true, values: { ...current } };
      revealed = true;
      return { ok: false, errors: found };
    },
    render() {
      const shown = errors();
      const fields: FormField[] = options.fields.map((field) => {
        if (field.kind === "button") return field;
        const { validate: _v, ...rest } = field as Input & {
          validate?: unknown;
        };
        const { required: _r, ...bare } = rest as typeof rest & {
          required?: boolean;
        };
        const value = current[field.id] as FieldValue;
        const message =
          revealed || touched.has(field.id) ? shown[field.id] : undefined;
        return {
          ...bare,
          value,
          ...(message === undefined || field.kind === "checkbox"
            ? {}
            : { error: message }),
        } as FormField;
      });
      return {
        type: "form",
        id: options.id,
        change: options.change,
        fields,
      };
    },
  };
}

function check(field: Input, value: FieldValue): FieldValue {
  const want =
    field.kind === "number"
      ? "number"
      : field.kind === "checkbox"
        ? "boolean"
        : "string";
  if (typeof value !== want) {
    throw new Error(
      `field "${field.id}" takes a ${want}, not a ${typeof value}`,
    );
  }
  if (
    field.kind === "select" &&
    !field.options.some((option) => option.value === value)
  ) {
    throw new Error(`"${String(value)}" is not an option of "${field.id}"`);
  }
  return value;
}
