// server/lib/translate.js
//
// Best-effort Tigrinya→English translation for a seller's product name,
// used only as a default when they leave "Name in English" blank (see
// routes/seller-products.js) — a seller can always type their own
// English name instead, which is never overwritten.
//
// This calls Google Translate's public web endpoint rather than the
// paid Cloud Translation API: it needs no API key, no billing account,
// and no setup from Michaele, which matters a lot more here than
// translation quality for a two-or-three-word product name. The
// tradeoff is real and worth naming: it's an unofficial, undocumented
// endpoint, not a supported API — Google can rate-limit, change or
// block it at any time without notice. If that ever happens, product
// creation still succeeds; name_en just stays unset and the storefront
// falls back to showing `name` in both languages, exactly as it did
// before this feature existed.

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const TIMEOUT_MS = 4000;

async function translateToEnglish(text) {
  if (!text || typeof text !== 'string') return null;

  const params = new URLSearchParams({ client: 'gtx', sl: 'ti', tl: 'en', dt: 't', q: text });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(`${ENDPOINT}?${params}`, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const segments = data?.[0];
    if (!Array.isArray(segments)) return null;
    const translated = segments.map((seg) => seg?.[0] || '').join('').trim();
    return translated || null;
  } catch (err) {
    console.warn('product name auto-translate failed (non-fatal):', err.message);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { translateToEnglish };
