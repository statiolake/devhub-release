/**
 * A page's `form` drawn; the rules are `formModel.ts`'s. A text or number field
 * being typed in is a real input that takes the keys (`PAGE_INPUT`).
 */

import { FieldError } from "../../../shell/components/FieldError";
import { entersBy } from "../../../shell/components/shell/entersBy";
import { leavesBy } from "../../../shell/components/shell/leavesBy";
import { useEffect, useRef, type FocusEvent } from "react";
import type {
  FormField,
  FormNode,
} from "../../../../../../packages/extension-api/devhub";
import { PageButton, KEEPS_KEYS } from "./PageButton";
import { chosenLabel, fieldValue, typedIn, type FormState } from "./formModel";
import { PAGE_INPUT } from "./List";
import { mayTakeFocus } from "../../../shell/window/keyboard";
import { windowBlurred } from "./windowBlurred";
import type { NodeViewProps } from "./surface";
import { partId, buttonKey } from "./model";

export function FormView({
  page,
  region,
  node,
  form,
  focused,
}: NodeViewProps<FormNode> & {
  readonly form: FormState;
}) {
  return (
    <div className="devhub-extension-page-form" role="form">
      {node.fields.map((field, index) => (
        <FieldRow
          key={
            field.kind === "button" ? buttonKey(field.action, index) : field.id
          }
          page={page}
          region={region}
          field={field}
          index={index}
          form={form}
          current={focused && form.focus === index}
        />
      ))}
    </div>
  );
}

function FieldRow({
  page,
  region,
  field,
  index,
  form,
  current,
}: Pick<NodeViewProps<unknown>, "page" | "region"> & {
  readonly field: FormField;
  readonly index: number;
  readonly form: FormState;
  readonly current: boolean;
}) {
  const draft = form.focus === index ? form.draft : undefined;
  const editing = draft !== undefined;
  const press = () => {
    page.pressField(region, index);
  };
  const blurred = (event: FocusEvent<Element>) => {
    page.fieldBlurred(windowBlurred(event.currentTarget));
  };
  const value = fieldValue(form, field);
  const error = "error" in field ? field.error : undefined;
  const errorId = `${partId(page, region, index)}-error`;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  /** What a screen reader is told of the field, however it is drawn. */
  const spoken = {
    "aria-label": field.label,
    "aria-invalid": error === undefined ? undefined : true,
    "aria-describedby": error === undefined ? undefined : errorId,
  };
  const typing = (draft: { readonly text: string }) => ({
    ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
      inputRef.current = element;
    },
    ...spoken,
    value: draft.text,
    spellCheck: false,
    onChange: (event: { readonly target: { readonly value: string } }) => {
      page.typeField(event.target.value);
    },
    onBlur: blurred,
  });
  const lines = field.kind === "text" && field.multiline === true;
  useEffect(() => {
    const input = inputRef.current;
    // Drawn again with what was being typed (a UI host started again), it takes
    // the keys from nowhere else.
    if (editing && input !== null && mayTakeFocus(input)) input.focus();
  }, [editing]);
  return (
    <div
      className="devhub-extension-page-field"
      data-focused={current ? "" : undefined}
      data-kind={field.kind}
    >
      {field.kind === "button" ? (
        <PageButton action={field} tabIndex={-1} onClick={press}>
          <span>{field.label}</span>
        </PageButton>
      ) : (
        <>
          <span className="devhub-extension-page-field-label">
            {field.label}
          </span>
          <div className="devhub-extension-page-field-control">
            {draft !== undefined && typedIn(field) !== undefined ? (
              lines ? (
                <textarea
                  {...typing(draft)}
                  className={`mac-field ${PAGE_INPUT}`}
                  data-size="panel"
                  rows={4}
                  onKeyDown={(event) => {
                    if (leavesBy(event)) page.leaveField();
                  }}
                />
              ) : (
                <input
                  {...typing(draft)}
                  className={`mac-field ${PAGE_INPUT}`}
                  inputMode={field.kind === "number" ? "decimal" : undefined}
                  onKeyDown={(event) => {
                    if (entersBy(event) || leavesBy(event)) page.leaveField();
                  }}
                />
              )
            ) : field.kind === "checkbox" ? (
              <input
                type="checkbox"
                className="mac-checkbox"
                tabIndex={-1}
                checked={value === true}
                aria-label={field.label}
                {...KEEPS_KEYS}
                onChange={press}
              />
            ) : (
              <div
                className={`${field.kind === "select" ? "mac-popup" : "mac-field"} devhub-extension-page-box`}
                role={field.kind === "select" ? "combobox" : "textbox"}
                {...spoken}
                aria-readonly="true"
                aria-expanded={field.kind === "select" ? false : undefined}
                data-size={lines ? "panel" : undefined}
                onClick={press}
              >
                {field.kind === "select" ? (
                  <span>{chosenLabel(field.options, value)}</span>
                ) : String(value) === "" ? (
                  <span className="devhub-extension-page-dim">
                    {field.kind === "text" ? (field.placeholder ?? "") : ""}
                  </span>
                ) : (
                  <span>{String(value)}</span>
                )}
              </div>
            )}
            {error === undefined ? null : (
              <FieldError id={errorId}>{error}</FieldError>
            )}
          </div>
        </>
      )}
    </div>
  );
}
