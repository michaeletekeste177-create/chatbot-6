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

// A Render free-tier instance that's gone to sleep can take 30-60
// seconds to fully wake — during that window its own proxy sometimes
// answers with a 502/503 before the app is actually listening. A fixed
// short retry can't outlast that; this backs off for increasingly
// longer waits (2s, 4s, 8s, 15s, 20s — about 49s of retrying on top of
// each attempt's own time) so a visitor who lands during a cold start
// still gets real products instead of an error, with nothing but the
// loading skeleton visible the whole time (see renderGrid in main.js).
const RETRY_DELAYS_MS = [2000, 4000, 8000, 15000, 20000];

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadAll() {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await fetch(`${API_BASE}/products?limit=100`);
      if (!res.ok) throw new Error(`Request failed: ${res.status}`);
      const { products } = await res.json();
      if (!Array.isArray(products)) throw new Error('Unexpected response from server');
      return products;
    } catch (err) {
      lastError = err;
      if (attempt < RETRY_DELAYS_MS.length) await wait(RETRY_DELAYS_MS[attempt]);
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
