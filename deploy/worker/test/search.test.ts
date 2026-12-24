import { describe, expect, it } from "vitest";
import { NEWEST_FIRST, PLACES, SOURCES } from "../src/catalogue";
import { buildIndex, queryIds, queryTerms, search, STRONG_MATCH } from "../src/search";

const index = buildIndex(SOURCES);
const nasaIds = (query: string) => search(index, query).map((hit) => SOURCES[hit.source_id - 1]!.nasa_id);

describe("catalogue", () => {
  it("has every image, with a place and a readable caption", () => {
    expect(SOURCES).toHaveLength(100);
    expect(PLACES).toHaveLength(100);
    expect(new Set(SOURCES.map((s) => s.nasa_id)).size).toBe(100);
    expect(SOURCES.every((s) => s.image_url.endsWith(".jpg") && s.short_title)).toBe(true);
    // No HTML left over: cleanText() knows only the entities in today's data.
    expect(SOURCES.filter((s) => /&#?\w+;|<\/?\w+>/.test(s.title + s.description))).toEqual([]);
  });

  it("lists the newest image first", () => {
    const dates = NEWEST_FIRST.map((s) => Date.parse(s.date_created));
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
  });
});

describe("queryTerms", () => {
  it("stems words and drops the ones that say nothing", () => {
    expect(queryTerms("images of Mars rovers")).toEqual(queryTerms("mars rover"));
    expect(queryTerms("the photo of")).toEqual([]);
  });
});

// The same cases as test_query_ids in backend/tests/test_scoring.py.
describe("queryIds", () => {
  it.each([
    ["STS-135 crew", ["STS-135"]],
    ["Expedition 61", ["Expedition 61"]],
    ["Soyuz MS-13 landing", ["MS-13"]],
    ["PIA22505", ["PIA22505"]],
    ["61", ["61"]],
    ["launch in 2011", []],
    ["Mars 2020", []],
    ["Expedition 1844", ["Expedition 1844"]],
    ["KSC-2011-4910", ["KSC-2011-4910"]],
  ])("%s", (query, expected) => expect(queryIds(query)).toEqual(expected));
});

describe("search", () => {
  it("finds an image by its NASA id", () => {
    expect(nasaIds("PIA22505")).toEqual(["PIA22505"]);
  });

  it("marks only images with the queried ID as strong", () => {
    const hits = search(index, "STS-135");
    expect(hits[0]!.confidence).toBeGreaterThanOrEqual(STRONG_MATCH);
    for (const hit of hits) {
      const { title, description, keywords } = SOURCES[hit.source_id - 1]!;
      const hasId = /STS-135\b/i.test([title, description, ...keywords].join(" "));
      expect(hit.confidence >= STRONG_MATCH).toBe(hasId);
      expect(hit.id_rule === "halved").toBe(!hasId);
    }
  });

  it("finds word forms, in any case", () => {
    expect(nasaIds("ROVERS")).toEqual(nasaIds("rover"));
    expect(nasaIds("rover").length).toBeGreaterThan(0);
  });

  it("ranks best first and keeps scores within 0 to 1", () => {
    const scores = search(index, "space shuttle launch").map((hit) => hit.confidence);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(scores.every((score) => score > 0 && score < 1)).toBe(true);
  });

  it("returns nothing for words no image has, or only stop words", () => {
    expect(search(index, "zzqx")).toEqual([]);
    expect(search(index, "of the")).toEqual([]);
    expect(search(index, "%%%")).toEqual([]);
  });
});
