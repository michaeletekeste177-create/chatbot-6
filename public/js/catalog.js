// public/js/catalog.js
//
// Loads the product catalog from the backend.

import { API_BASE } from './config.js';

let cache = null;

export async function fetchProducts({ category = '', audience = '' } = {}) {
  if (!cache) {
    cache = await loadAll();
  }

  return cache.filter((p) => {
    if (category && p.category !== category) return false;
    if (audience && p.audience && p.audience !== audience && p.audience !== 'unisex') return false;
    return true;
  });
}

export function searchProducts(query) {
  const q = query.trim().toLowerCase();
  if (!q || !cache) return [];
  return cache.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      (p.description || '').toLowerCase().includes(q)
  );
}

export function getProductById(id) {
  return (cache || []).find((p) => p.id === id);
}

// The Render backend can take a few seconds to respond right after
// waking from an idle sleep (see UptimeRobot ping — this just covers
// the rare miss). A couple of quick retries turns that into a slightly
// longer load instead of a hard error on the very first blip.
const LOAD_RETRIES = 2;
const RETRY_DELAY_MS = 1500;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadAll() {
  let lastError;
  for (let attempt = 0; attempt <= LOAD_RETRIES; attempt++) {
    try {
      const res = await fetch(`${API_BASE}/products?limit=100`);
      if (!res.ok) throw new Error(`Request failed: ${res.status}`);
      const { products } = await res.json();
      if (!Array.isArray(products)) throw new Error('Unexpected response from server');
      return products;
    } catch (err) {
      lastError = err;
      if (attempt < LOAD_RETRIES) await wait(RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

// Lets the UI reflect a just-submitted review's updated average/count
// immediately, without waiting for the next full catalog reload.
export function updateCachedProductStats(productId, { avgRating, reviewCount } = {}) {
  const product = (cache || []).find((p) => p.id === productId);
  if (product) {
    if (avgRating !== undefined) product.avgRating = avgRating;
    if (reviewCount !== undefined) product.reviewCount = reviewCount;
  }
}
