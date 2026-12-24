/// <reference types="vite/client" />

/**
 * True in the Cloudflare build (`npm run build:keyword`), whose backend matches words only.
 * The UI then has no Combined / Keywords toggle and never mentions meaning.
 */
export const KEYWORD_ONLY = import.meta.env.VITE_SEARCH === "keyword";
