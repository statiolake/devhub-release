/**
 * A page's `form`: labelled fields in the UI font, one per row, the
 * focused one with the accent (as a list's row) while the page has the keys.
 * A text or number field being typed in is a real input that takes the
 * keys (`PAGE_INPUT`); `<Esc>` leaves it, and so does `<CR>` in a one-line
 * field. The rules are `formModel.ts`'s.
 */

import { isImeComposing } from "../../../model/ime";
import { useEffect, useRef, type FocusEvent } from "react";
import type {
  FormField,
  FormNode,
} from "../../../../../../packages/extension-api/devhub";
import { actionTitle } from "./actionTitle";
import { fieldValue, type FormState } from "./formModel";
import { PAGE_INPUT } from "./List";
import { mayTakeFocus } from "../../../shell/window/keyboard";
import { windowBlurred } from "./windowBlurred";
import type { ExtensionPage } from "./surface";

export function FormView({
  page,
  region,
  node,
  form,
  focused,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: FormNode;
  readonly form: FormState;
  /** The page has the keys and this form is the region. */
  readonly focused: boolean;
}) {
  return (
    <div className="devhub-extension-page-form" role="form">
      {node.fields.map((field, index) => (
        <FieldRow
          key={
            field.kind === "button"
              ? `${field.action}-${String(index)}`
              : field.id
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
}: {
  readonly page: ExtensionPage;
  readonly region: string;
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
  const errorId = `devhub-page-${page.id}-${region}-${String(index)}-error`;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const input = inputRef.current;
    // Drawn again with what was being typed (a UI host started again), it
    // takes the keys from nowhere else.
    if (editing && input !== null && mayTakeFocus(input)) input.focus();
  }, [editing]);
  const disabled = field.kind === "button" ? field.disabled : undefined;
  return (
    <div
      className="devhub-extension-page-field"
      data-focused={current ? "" : undefined}
      data-kind={field.kind}
    >
      {field.kind === "button" ? (
        <button
          type="button"
          className="mac-button"
          tabIndex={-1}
          aria-disabled={disabled === undefined ? undefined : true}
          title={disabled ?? actionTitle(field)}
          onPointerDown={(event) => {
            event.preventDefault();
          }}
          onClick={press}
        >
          <span>{field.label}</span>
        </button>
      ) : (
        <>
          <span className="devhub-extension-page-field-label">
            {field.label}
          </span>
          <div className="devhub-extension-page-field-control">
            {draft !== undefined &&
            (field.kind === "text" || field.kind === "number") ? (
              field.kind === "text" && field.multiline === true ? (
                <textarea
                  ref={(element) => {
                    inputRef.current = element;
                  }}
                  className={`mac-field ${PAGE_INPUT}`}
                  data-size="panel"
                  aria-label={field.label}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : errorId}
                  value={draft.text}
                  rows={4}
                  spellCheck={false}
                  onChange={(event) => {
                    page.typeField(event.target.value);
                  }}
                  onBlur={blurred}
                  onKeyDown={(event) => {
                    if (isImeComposing(event.nativeEvent)) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      page.leaveField();
                    }
                  }}
                />
              ) : (
                <input
                  ref={(element) => {
                    inputRef.current = element;
                  }}
                  className={`mac-field ${PAGE_INPUT}`}
                  aria-label={field.label}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : errorId}
                  inputMode={field.kind === "number" ? "decimal" : undefined}
                  value={draft.text}
                  spellCheck={false}
                  onChange={(event) => {
                    page.typeField(event.target.value);
                  }}
                  onBlur={blurred}
                  onKeyDown={(event) => {
                    if (isImeComposing(event.nativeEvent)) return;
                    if (event.key === "Enter" || event.key === "Escape") {
                      event.preventDefault();
                      page.leaveField();
                    }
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
                onPointerDown={(event) => {
                  // The page keeps the keys; the press is the model's.
                  event.preventDefault();
                }}
                onChange={press}
              />
            ) : (
              <div
                className={`${field.kind === "select" ? "mac-popup" : "mac-field"} devhub-extension-page-box`}
                role={field.kind === "select" ? "combobox" : "textbox"}
                aria-label={field.label}
                aria-readonly="true"
                aria-expanded={field.kind === "select" ? false : undefined}
                aria-invalid={error === undefined ? undefined : true}
                aria-describedby={error === undefined ? undefined : errorId}
                data-size={
                  field.kind === "text" && field.multiline === true
                    ? "panel"
                    : undefined
                }
                onClick={press}
              >
                {field.kind === "select" ? (
                  <span>
                    {field.options.find((option) => option.value === value)
                      ?.label ?? String(value)}
                  </span>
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
              <p
                id={errorId}
                className="mac-field-note"
                data-tone="error"
                role="alert"
              >
                {error}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
