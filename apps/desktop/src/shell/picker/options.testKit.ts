import { screen, within } from "@testing-library/react";

/** Each row as its name and, after a bar, its second line. */
export function optionNames(): string[] {
  return screen.getAllByRole("option").map((option) => {
    const title = option.querySelector(".mac-list-title")?.textContent ?? "";
    const detail = option.querySelector(".mac-list-subtitle")?.textContent;
    return detail === undefined ? title : `${title} | ${detail}`;
  });
}

/** The answers of the confirmation on screen, in the order they are drawn. */
export function answerNames(): string[] {
  return within(screen.getByRole("alertdialog"))
    .getAllByRole("button")
    .map((button) => button.textContent ?? "");
}
