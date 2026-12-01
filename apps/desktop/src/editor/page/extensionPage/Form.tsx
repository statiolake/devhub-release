/**
 * A page's `form` (XT8): labelled fields in the UI font, one per row, the
 * focused one with the accent (as a list's row) while the page has the keys.
 * A text or number field being typed in is a real input that takes the
 * keys (`PAGE_INPUT`); `<Esc>` leaves it, and so does `<CR>` in a one-line
 * field. The rules are `formModel.ts`'s.
 */

import { useEffect, useRef } from "react";
import type {
  FormField,
  FormNode,
} from "../../../../../../packages/extension-api/devhub";
import { Chevron } from "../fileTree/icons";
import { fieldValue, type FormState } from "./formModel";
import { keyLabels } from "./keyLabel";
import { PAGE_INPUT } from "./List";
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
  const editing = form.editing && form.focus === index;
  const press = () => {
    page.pressField(region, index);
  };
  const value = fieldValue(form, field);
  const error = "error" in field ? field.error : undefined;
  const errorId = `devhub-page-${page.id}-${region}-${String(index)}-error`;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (editing) inputRef.current?.focus();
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
          className="devhub-extension-page-button"
          tabIndex={-1}
          aria-disabled={disabled === undefined ? undefined : true}
          title={disabled}
          onPointerDown={(event) => {
            event.preventDefault();
          }}
          onClick={press}
        >
          <span>{field.label}</span>
          {field.key === undefined ? null : (
            <kbd className="devhub-extension-page-kbd">
              {keyLabels(field.key).join(" ")}
            </kbd>
          )}
        </button>
      ) : (
        <>
          <span className="devhub-extension-page-field-label">
            {field.label}
          </span>
          <div className="devhub-extension-page-field-control">
            {editing && (field.kind === "text" || field.kind === "number") ? (
              field.kind === "text" && field.multiline === true ? (
                <textarea
                  ref={(element) => {
                    inputRef.current = element;
                  }}
                  className={`${PAGE_INPUT} devhub-extension-page-textarea`}
                  aria-label={field.label}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : errorId}
                  value={form.draft}
                  rows={4}
                  spellCheck={false}
                  onChange={(event) => {
                    page.typeField(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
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
                  className={PAGE_INPUT}
                  aria-label={field.label}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : errorId}
                  inputMode={field.kind === "number" ? "decimal" : undefined}
                  value={form.draft}
                  spellCheck={false}
                  onChange={(event) => {
                    page.typeField(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter" || event.key === "Escape") {
                      event.preventDefault();
                      page.leaveField();
                    }
                  }}
                />
              )
            ) : field.kind === "checkbox" ? (
              <span
                className="devhub-extension-page-checkbox"
                role="checkbox"
                aria-checked={value === true}
                aria-label={field.label}
                onClick={press}
              >
                {value === true ? "✓" : ""}
              </span>
            ) : (
              <div
                className="devhub-extension-page-box"
                role={field.kind === "select" ? "combobox" : "textbox"}
                aria-label={field.label}
                aria-readonly="true"
                aria-expanded={field.kind === "select" ? false : undefined}
                aria-invalid={error === undefined ? undefined : true}
                aria-describedby={error === undefined ? undefined : errorId}
                data-multiline={
                  field.kind === "text" && field.multiline === true
                    ? ""
                    : undefined
                }
                onClick={press}
              >
                {field.kind === "select" ? (
                  <>
                    <span>
                      {field.options.find((option) => option.value === value)
                        ?.label ?? String(value)}
                    </span>
                    <Chevron open />
                  </>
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
              <div
                id={errorId}
                className="devhub-extension-page-error"
                role="alert"
              >
                {error}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
