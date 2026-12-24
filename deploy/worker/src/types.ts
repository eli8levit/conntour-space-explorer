// The JSON contract, the same as backend/models.py and frontend/src/api/types.ts.

export interface Place {
  body: string;
  lat: number | null;
  lon: number | null;
  label: string;
  provenance: string;
}

export interface Source {
  id: number;
  nasa_id: string;
  title: string;
  short_title: string | null;
  description: string;
  date_created: string;
  center: string;
  keywords: string[];
  photographer: string | null;
  credit: string | null;
  location: string | null;
  image_url: string;
  width: number | null;
  height: number | null;
  thumb_url: string;
  place: Place | null;
}

export interface PlacePin extends Place {
  source_id: number;
  nasa_id: string;
  title: string;
  short_title: string | null;
  thumb_url: string;
  date_created: string;
}

export type IdRule = "raised" | "halved";

/** One scored result, as stored in the history snapshot. Best first; the rank is its position. */
export interface ScoredHit {
  source_id: number;
  confidence: number;
  /** The confidence before the ID rule. */
  keyword_score: number;
  id_rule: IdRule | null;
}

/** One stored search. */
export interface StoredSearch {
  id: number;
  query: string;
  created_at: string;
  hits: ScoredHit[];
}
