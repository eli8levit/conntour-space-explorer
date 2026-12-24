// Keyword search over the archive, in memory: 100 images need no index and no database.
// It scores like the Python backend's keyword mode (ts_rank_cd over an OR of the query's
// words, times the share of the words found), so confidences mean the same in both.
import { stemmer } from "stemmer";
import type { IdRule, ScoredHit, Source } from "./types";

/** What one occurrence of a word is worth, by field (Postgres's default A, B and C weights). */
const TITLE_WEIGHT = 1;
const KEYWORD_WEIGHT = 0.4;
const CAPTION_WEIGHT = 0.2;

/** Results at or above this are "strong". Mirrors backend/config.py and frontend/src/lib/match.ts. */
export const STRONG_MATCH = 0.5;
/** Lower than the backend's 0.12, which was tuned with the meaning score: here one of two
 * words found once in a caption (0.08) must still be a result. */
const MIN_CONFIDENCE = 0.05;
const MAX_RESULTS = 50;
/** Images without the ID a query names ("STS-135") get this share of their score. */
const ID_MISMATCH_FACTOR = 0.5;

// Words that say nothing about an image, including "photo of" and the like.
const STOP_WORDS = new Set(
  (
    "a about after all an and any are as at be been before being between both but by can did do does during each " +
    "few for from had has have he her here his how i if in into is it its me more most my no not of on or other " +
    "our out over she so some such than that the their them then there these they this those through to too under " +
    "up very was we were what when where which while who why will with you your " +
    "image images photo photos picture pictures"
  ).split(" "),
);

/** Lower-case words and numbers. "STS-135" gives sts, 135, so an ID is a phrase of tokens. */
function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stemmer);
}

/** The distinct words a query searches for. */
export function queryTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => !STOP_WORDS.has(word)).map(stemmer))];
}

const ID_WORD = /[A-Za-z0-9]+(?:[-.][A-Za-z0-9]+)*/g;
const YEAR = /^(?:19|20)\d\d$/;

/**
 * The IDs a query names: words with a digit ("STS-135", "PIA22505"). A bare number keeps the
 * word before it ("Expedition 61"); a year is a date, not an ID. A port of query_ids() in
 * backend/services/scoring.py.
 */
export function queryIds(query: string): string[] {
  const words = query.match(ID_WORD) ?? [];
  return words.flatMap((word, i) => {
    if (!/\d/.test(word) || YEAR.test(word)) return [];
    const previous = words[i - 1];
    return /^\d+$/.test(word) && previous && !/\d/.test(previous) ? [`${previous} ${word}`] : [word];
  });
}

interface Document {
  id: number;
  /** Word -> the summed weight of all its occurrences. */
  weights: Map<string, number>;
  /** All tokens, space-separated and padded, to look for phrases in. One entry per field. */
  phrases: string[];
}

export type SearchIndex = Document[];

function phrase(text: string): string {
  return ` ${tokens(text).join(" ")} `;
}

export function buildIndex(sources: Source[]): SearchIndex {
  return sources.map((source) => {
    const fields: [string, number][] = [
      [`${source.title} ${source.nasa_id}`, TITLE_WEIGHT],
      [source.keywords.join(" "), KEYWORD_WEIGHT],
      [source.description, CAPTION_WEIGHT],
    ];
    const weights = new Map<string, number>();
    for (const [text, weight] of fields) {
      for (const token of tokens(text)) weights.set(token, (weights.get(token) ?? 0) + weight);
    }
    return { id: source.id, weights, phrases: fields.map(([text]) => phrase(text)) };
  });
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Every image with at least one of the query's words, best first. */
export function search(index: SearchIndex, query: string): ScoredHit[] {
  const terms = queryTerms(query);
  const ids = queryIds(query).map(phrase);
  const hits: ScoredHit[] = [];

  for (const document of index) {
    const found = terms.filter((term) => document.weights.has(term));
    if (found.length === 0) continue;
    const weight = found.reduce((sum, term) => sum + document.weights.get(term)!, 0);
    const keywordScore = (weight / (weight + 1)) * (found.length / terms.length);
    let confidence = keywordScore;

    // An ID in the query decides the tier: only images with that exact ID can be strong.
    let idRule: IdRule | null = null;
    if (ids.length > 0) {
      const hasIds = ids.every((id) => document.phrases.some((text) => text.includes(id)));
      if (!hasIds) [confidence, idRule] = [confidence * ID_MISMATCH_FACTOR, "halved"];
      else if (confidence < STRONG_MATCH) [confidence, idRule] = [STRONG_MATCH, "raised"];
    }
    if (confidence >= MIN_CONFIDENCE) {
      hits.push({
        source_id: document.id,
        confidence: round4(confidence),
        keyword_score: round4(keywordScore),
        id_rule: idRule,
      });
    }
  }
  // The id breaks ties, so equal scores keep a stable order.
  return hits.sort((a, b) => b.confidence - a.confidence || a.source_id - b.source_id).slice(0, MAX_RESULTS);
}
