// server/lib/translate.js
//
// Best-effort Tigrinya→English translation for a seller's product name,
// used only as a default when they leave "Name in English" blank (see
// routes/seller-products.js) — a seller can always type their own
// English name instead, which is never overwritten.
//
// If GOOGLE_TRANSLATE_API_KEY is set (Michaele's own Cloud Translation
// API key — see README), that's tried first: it's the supported,
// reliable path, and worth the setup because the free fallback
// endpoints below turned out unreachable from Render's own servers in
// practice (their outbound IPs get treated as bot traffic), not just
// occasionally slow. Without a key, or if the official call fails for
// any reason, falls back to the same free, keyless services as
// before — each gets a couple of quick retries, and a second
// independent free service is tried before giving up. If everything
// fails, product creation still succeeds; name_en just stays unset
// and the storefront falls back to showing `name` in both languages,
// exactly as it did before this feature existed.

const CLOUD_TRANSLATION_ENDPOINT = 'https://translation.googleapis.com/language/translate/v2';
const GOOGLE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';
const TIMEOUT_MS = 4000;
const RETRY_DELAY_MS = 400;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function viaCloudTranslationApi(text) {
  const apiKey = process.env.GOOGLE_TRANSLATE_API_KEY;
  if (!apiKey) return null;
  const params = new URLSearchParams({ key: apiKey, q: text, source: 'ti', target: 'en', format: 'text' });
  const res = await fetchWithTimeout(`${CLOUD_TRANSLATION_ENDPOINT}?${params}`);
  if (!res.ok) {
    console.warn('Cloud Translation API call failed:', res.status, await res.text().catch(() => ''));
    return null;
  }
  const data = await res.json();
  const translated = data?.data?.translations?.[0]?.translatedText;
  return translated?.trim() || null;
}

async function viaGoogle(text) {
  const params = new URLSearchParams({ client: 'gtx', sl: 'ti', tl: 'en', dt: 't', q: text });
  const res = await fetchWithTimeout(`${GOOGLE_ENDPOINT}?${params}`);
  if (!res.ok) return null;
  const data = await res.json();
  const segments = data?.[0];
  if (!Array.isArray(segments)) return null;
  const translated = segments.map((seg) => seg?.[0] || '').join('').trim();
  return translated || null;
}

async function viaMyMemory(text) {
  const params = new URLSearchParams({ q: text, langpair: 'ti|en' });
  const res = await fetchWithTimeout(`${MYMEMORY_ENDPOINT}?${params}`);
  if (!res.ok) return null;
  const data = await res.json();
  const translated = data?.responseData?.translatedText;
  // MyMemory's fallback behaviour for a language pair it can't handle
  // is to hand the input straight back unchanged — not a real
  // translation, so it must not be mistaken for a successful one.
  if (!translated || translated.trim().toLowerCase() === text.trim().toLowerCase()) return null;
  return translated.trim();
}

async function withRetries(fn, text, attempts = 2) {
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await fn(text);
      if (result) return result;
    } catch (err) {
      console.warn(`translate attempt ${i + 1}/${attempts} via ${fn.name} failed (non-fatal):`, err.message);
    }
    if (i < attempts - 1) await sleep(RETRY_DELAY_MS);
  }
  return null;
}

async function translateToEnglish(text) {
  if (!text || typeof text !== 'string') return null;
  return (
    (await withRetries(viaCloudTranslationApi, text)) ||
    (await withRetries(viaGoogle, text)) ||
    (await withRetries(viaMyMemory, text))
  );
}

module.exports = { translateToEnglish };
