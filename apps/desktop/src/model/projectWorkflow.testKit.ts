export const laneIs = (name: string) =>
  [
    { fact: "issue.state", equals: "open" },
    { fact: "issue.lane", equals: name },
  ] as const;
