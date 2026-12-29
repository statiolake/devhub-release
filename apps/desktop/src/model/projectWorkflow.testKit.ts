/** What a state is taken by: an open Issue in the lane `name`. */
export const laneIs = (name: string) =>
  [
    { fact: "issue.state", equals: "open" },
    { fact: "issue.lane", equals: name },
  ] as const;
