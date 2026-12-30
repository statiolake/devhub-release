import type { FormField } from "./elicitationForm.js";

export const aFormField = (
  over: Pick<FormField, "input"> & Partial<FormField>,
): FormField => ({
  key: "list",
  label: "List",
  description: undefined,
  required: true,
  ...over,
});
