/** What a web page is called: its title, or its address while it has none. */
export const pageName = (page: {
  readonly title: string;
  readonly url: string;
}): string => (page.title === "" ? page.url : page.title);

/** That an Agent, `name`, operates the page. */
export const operatedBy = (name: string): string => `${name} が操作中`;
