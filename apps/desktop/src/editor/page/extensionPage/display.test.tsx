// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MarkdownView } from "./Display";

afterEach(cleanup);

it("a page's Markdown draws no HTML of its text, fetches no picture and follows no link", () => {
  const { container } = render(
    <MarkdownView
      node={{
        type: "markdown",
        text: '**bold** <img src="https://example.com/a.png"> ![a cat](https://example.com/b.png) [there](https://example.com)\n\n<iframe src="https://example.com"></iframe>',
      }}
    />,
  );
  expect(container.querySelector("strong")).toHaveTextContent("bold");
  expect(
    container.querySelectorAll("img, iframe, a, [src], [href]"),
  ).toHaveLength(0);
  expect(container).toHaveTextContent("a cat there");
  expect(container).not.toHaveTextContent("iframe");
});
