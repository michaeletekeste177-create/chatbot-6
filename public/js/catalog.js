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

async function loadAll() {
  const res = await fetch(`${API_BASE}/products?limit=100`);
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  const { products } = await res.json();
  if (!Array.isArray(products)) throw new Error('Unexpected response from server');
  return products;
}
