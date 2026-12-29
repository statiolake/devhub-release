/**
 * The form of a request that asks for fields to be filled in.
 */

import { FieldError } from "../components/FieldError";
import {
  formContent,
  type FormField,
  type FormValues,
  initialValues,
} from "../../model/elicitationForm";
import type { Answering } from "./RequestCard";
import { useId, useState } from "react";
import { OptionRow } from "./QuestionOptions";

/**
 * An elicitation's form: a control for each field, and under a field what is
 * wrong with it once the person has tried to accept. With no fields it is
 * nothing to see, and accepting it sends nothing filled in.
 */
export function ElicitationForm({
  id,
  fields,
  busy,
  send,
}: {
  readonly id: string;
  readonly fields: readonly FormField[];
} & Answering) {
  const [values, setValues] = useState<FormValues>(() => initialValues(fields));
  /** The person has tried to accept: what is wrong is said, for as long as it is. */
  const [tried, setTried] = useState(false);
  const { problems } = formContent(fields, values);
  const set = (key: string, value: string | readonly string[]) =>
    setValues((before) => ({ ...before, [key]: value }));
  return (
    <form
      id={id}
      className="conversation-request-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        setTried(true);
        if (Object.keys(problems).length === 0)
          send({ kind: "answers", values });
      }}
    >
      {fields.map((field) => (
        <FieldControl
          key={field.key}
          field={field}
          value={values[field.key]!}
          problem={tried ? problems[field.key] : undefined}
          set={(value) => set(field.key, value)}
        />
      ))}
    </form>
  );
}

function FieldControl({
  field,
  value,
  problem,
  set,
}: {
  readonly field: FormField;
  readonly value: string | readonly string[];
  readonly problem: string | undefined;
  readonly set: (value: string | readonly string[]) => void;
}) {
  const id = useId();
  const { input } = field;
  const label = field.required ? `${field.label} *` : field.label;
  const said = (
    <>
      {field.description === undefined ? null : (
        <p className="mac-field-note" id={`${id}-description`}>
          {field.description}
        </p>
      )}
      {problem === undefined ? null : (
        <FieldError id={`${id}-problem`}>{problem}</FieldError>
      )}
    </>
  );
  const describedBy =
    [
      field.description === undefined ? undefined : `${id}-description`,
      problem === undefined ? undefined : `${id}-problem`,
    ]
      .filter((part) => part !== undefined)
      .join(" ") || undefined;
  if (input.kind === "choice") {
    const chosen = typeof value === "string" ? [value] : value;
    return (
      <fieldset
        className="conversation-question conversation-form-field"
        data-invalid={problem === undefined ? undefined : true}
        aria-describedby={describedBy}
      >
        <legend className="conversation-form-label">{label}</legend>
        <div className="conversation-question-options">
          {input.options.map((option) => (
            <OptionRow
              key={option.value}
              multiple={input.multiple}
              label={option.label}
              description=""
              picked={chosen.includes(option.value)}
              shown={false}
              point={() => {}}
              control={
                <input
                  className="conversation-question-control"
                  type={input.multiple ? "checkbox" : "radio"}
                  name={`${id}-${field.key}`}
                  checked={chosen.includes(option.value)}
                  onChange={(event) =>
                    set(
                      !input.multiple
                        ? option.value
                        : event.target.checked
                          ? [...chosen, option.value]
                          : chosen.filter((item) => item !== option.value),
                    )
                  }
                />
              }
            />
          ))}
        </div>
        {said}
      </fieldset>
    );
  }
  if (typeof value !== "string")
    throw new Error(`field ${field.key} holds a list, but takes one value`);
  if (input.kind === "boolean") {
    return (
      <div
        className="conversation-form-field"
        data-invalid={problem === undefined ? undefined : true}
      >
        <label className="conversation-form-check">
          <input
            type="checkbox"
            className="mac-checkbox"
            checked={value === "true"}
            aria-describedby={describedBy}
            onChange={(event) => set(String(event.target.checked))}
          />
          {label}
        </label>
        {said}
      </div>
    );
  }
  return (
    <div
      className="conversation-form-field"
      data-invalid={problem === undefined ? undefined : true}
    >
      <label className="conversation-form-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="mac-field conversation-form-input"
        type={inputType(input)}
        // A number is typed as text: a number field reads what is no number as
        // empty, which would be left out of the answer without a word.
        inputMode={
          input.kind === "number" &&
          input.minimum !== undefined &&
          input.minimum >= 0
            ? input.integer
              ? "numeric"
              : "decimal"
            : undefined
        }
        value={value}
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={describedBy}
        onChange={(event) => set(event.target.value)}
      />
      {said}
    </div>
  );
}

function inputType(
  input: Extract<FormField["input"], { kind: "text" | "number" }>,
): string {
  if (input.kind === "number") return "text";
  switch (input.format) {
    case "email":
      return "email";
    case "uri":
      return "url";
    case "date":
      return "date";
    case "date-time":
    case undefined:
      return "text";
  }
}
