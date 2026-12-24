// The 100 NASA images, built from the same data files the Python backend seeds Postgres with.
// This mirrors parse_item() in backend/scripts/seed_db.py: keep the two in step.
import mock from "../../../backend/data/mock_data.json";
import placeRows from "../../../backend/data/places.json";
import titleRows from "../../../backend/data/titles.json";
import type { Place, PlacePin, Source } from "./types";

interface Link {
  href: string;
  render?: string;
  width?: number;
  height?: number;
}

interface Item {
  data: {
    nasa_id: string;
    title?: string;
    description?: string;
    date_created: string;
    center: string;
    keywords?: string[];
    photographer?: string;
    secondary_creator?: string;
    location?: string;
  }[];
  links?: Link[];
}

// Browser-friendly renditions, best first. ~orig is sometimes a TIFF, so only a JPEG counts.
const IMAGE_PREFERENCE = ["~medium.jpg", "~large.jpg", "~orig.jpg", "~small.jpg", "~thumb.jpg"];
const THUMB_PREFERENCE = ["~small.jpg", "~thumb.jpg"];

function pickLink(links: Link[], preference: string[]): Link {
  for (const suffix of preference) {
    const link = links.find(({ href }) => href.endsWith(suffix));
    if (link) return link;
  }
  return links[0]!;
}

/** Removes HTML tags and decodes the only two entities the captions contain. */
function cleanText(raw = ""): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replaceAll("&#0146;", "’")
    .replaceAll("&amp;", "&")
    .trim();
}

/** The photographer, else NASA's secondary_creator. Some records write "NASA_" for "NASA/". */
function creditOf(photographer = "", secondaryCreator = ""): string | null {
  const value = photographer.trim() || secondaryCreator.trim();
  return value ? value.replace(/^NASA_/, "NASA/") : null;
}

const places = new Map(placeRows.map(({ nasa_id, ...place }) => [nasa_id, place as Place]));
const titles = new Map(titleRows.map((row) => [row.nasa_id, row.short_title]));

function parseItem(item: Item, index: number): Source {
  const data = item.data[0]!;
  const links = (item.links ?? []).filter((link) => link.render === "image");
  const image = pickLink(links, IMAGE_PREFERENCE);
  const nasaId = data.nasa_id.trim();
  return {
    id: index + 1, // the id Postgres gives the row when the seed inserts the file in order
    nasa_id: nasaId,
    title: cleanText(data.title) || data.nasa_id,
    short_title: titles.get(nasaId) ?? null,
    description: cleanText(data.description),
    date_created: data.date_created,
    center: data.center,
    // Some items pack all keywords into one comma-separated string ("OPF2, VAB").
    keywords: (data.keywords ?? []).flatMap((k) => k.split(",")).map((k) => k.trim()).filter(Boolean),
    photographer: data.photographer ?? null,
    credit: creditOf(data.photographer, data.secondary_creator),
    location: data.location?.trim() || null,
    image_url: image.href,
    width: image.width ?? null,
    height: image.height ?? null,
    thumb_url: pickLink(links, THUMB_PREFERENCE).href,
    place: places.get(nasaId) ?? null,
  };
}

/** Every image, in id order. */
export const SOURCES: Source[] = (mock.collection.items as Item[]).map(parseItem);

const byId = new Map(SOURCES.map((source) => [source.id, source]));

export function getSource(id: number): Source | undefined {
  return byId.get(id);
}

/** Newest first, the order the archive is browsed in. */
export const NEWEST_FIRST: Source[] = [...SOURCES].sort(
  (a, b) => Date.parse(b.date_created) - Date.parse(a.date_created) || a.id - b.id,
);

/** Every image's place, without captions: the 3D scene loads all of them at once. */
export const PLACES: PlacePin[] = SOURCES.flatMap(({ id, nasa_id, title, short_title, thumb_url, date_created, place }) =>
  place ? [{ source_id: id, nasa_id, title, short_title, thumb_url, date_created, ...place }] : [],
);
