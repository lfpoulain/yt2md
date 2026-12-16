import { describe, expect, it } from "vitest";
import { commentsProgress } from "./commentsProgress";

describe("commentsProgress", () => {
  it("reads the latest position from the collection's output", () => {
    expect(commentsProgress([])).toBeNull();
    expect(commentsProgress(["Chaîne : Les Freres Poulain (405 vidéos listées)"])).toBeNull();
    expect(
      commentsProgress([
        "Chaîne : Les Freres Poulain (405 vidéos listées)",
        "[28/405] 4GRhBlqk15c : 274 commentaires, 3 unités (jamais collectée)",
        "[29/405] 4b1dZyaccQs : 151 commentaires, 2 unités (jamais collectée)",
        "",
        "Bilan des commentaires",
      ]),
    ).toEqual({ done: 29, total: 405 });
  });
});
