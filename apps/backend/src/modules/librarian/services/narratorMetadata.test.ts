import { describe, expect, it } from "vitest";
import {
  extractNarratorFromComments,
  normalizeNarratorList,
  parseNarratorCredit,
} from "./narratorMetadata.js";

describe("narratorMetadata", () => {
  describe("normalizeNarratorList", () => {
    it("normalizes arrays of strings, objects, and comma-separated strings", () => {
      expect(normalizeNarratorList([" Frank Muller ", "frank muller", ""])).toEqual(["Frank Muller"]);
      expect(normalizeNarratorList([{ name: "George Guidall" }, { name: "Davina Porter" }, { name: 42 }])).toEqual([
        "George Guidall",
        "Davina Porter",
      ]);
      expect(normalizeNarratorList("George Guidall,  Davina Porter , ")).toEqual([
        "George Guidall",
        "Davina Porter",
      ]);
      expect(normalizeNarratorList(null)).toEqual([]);
      expect(normalizeNarratorList(undefined)).toEqual([]);
    });
  });

  describe("parseNarratorCredit", () => {
    it.each([
      ["Read by Frank Muller", ["Frank Muller"]],
      ["read by Frank Muller", ["Frank Muller"]],
      ["Read by Frank Muller\rRead by Frank Muller", ["Frank Muller"]],
      ["Read by George Guidall &amp; Davina Porter", ["George Guidall", "Davina Porter"]],
      ["Read by Gabra Zackman;", ["Gabra Zackman"]],
      ["Read by: Richard Ferrone", ["Richard Ferrone"]],
      ["Narrated by Jem Matzan.", ["Jem Matzan"]],
      ["Read by Robert O&#39;Keefe", ["Robert O'Keefe"]],
      ["Read by Eric Sandvold\r\nUnabridged", ["Eric Sandvold"]],
      ["Read by Mark Bramhall\r\nLength:", ["Mark Bramhall"]],
    ])("extracts narrator from narrator-only credit %j", (input, expected) => {
      expect(parseNarratorCredit(input)).toEqual(expected);
    });

    it.each([
      null,
      "",
      "   ",
      "Read by ??",
      "Read by Multicast; Unabr",
      "Read by Full Cast; unabr",
      "Read by Unknown",
      "Read by SingleWord",
      "Read by One Two Three Four Five Six",
      "Read by A B\nSecond unrelated line",
      "Read by award-winning narrator Ray Porter\nIn New York Times bestselling author Jonathan Maberry's novel...",
      "A gripping novel about survival narrated by Frank Muller.",
      "Read by " + "A ".repeat(50),
    ])("rejects non-credit or ambiguous text %j", (input) => {
      expect(parseNarratorCredit(input)).toBeNull();
    });
  });

  describe("extractNarratorFromComments", () => {
    it("ignores technical comment frames and extracts from standard or ID3v1 comments", () => {
      expect(
        extractNarratorFromComments([
          { descriptor: "iTunNORM", text: "Read by Wrong Person" },
          { descriptor: "", text: "Read by Frank Muller" },
        ])
      ).toBe("Frank Muller");
      expect(
        extractNarratorFromComments([
          { descriptor: "ID3v1 Comment", text: "Read by Frank Muller" },
        ])
      ).toBe("Frank Muller");
    });

    it("returns undefined when absent or only real blurbs exist", () => {
      expect(extractNarratorFromComments(undefined)).toBeUndefined();
      expect(extractNarratorFromComments([{ descriptor: "", text: "A full synopsis of the novel." }])).toBeUndefined();
    });
  });
});
