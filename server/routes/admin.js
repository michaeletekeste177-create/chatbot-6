// server/routes/admin.js
//
// A tiny, single-purpose maintenance endpoint — not a general admin
// panel. Right now it does exactly one thing: back-fill name_en for
// products that existed before that column did, using the same free
// translation helper new listings use (see lib/translate.js and
// routes/seller-products.js). Gated by the same ADMIN_API_KEY shared
// secret as the refund route in routes/orders.js, but also accepts it
// as a `?key=` query parameter (see requireAdminViaHeaderOrQuery in
// lib/require-admin.js) so it can be triggered from a plain browser
// tab — not a general admin login, just enough to keep this off the
// public internet.

const express = require('express');
const { supabase } = require('../config/supabase');
const { translateToEnglish } = require('../lib/translate');
const { requireAdminViaHeaderOrQuery } = require('../lib/require-admin');

const router = express.Router();

// GET /api/admin/backfill-product-names?key=<ADMIN_API_KEY>
//
// Visit this URL once (a plain browser tab works) after adding
// products that predate name_en. Safe to run more than once: it only
// ever touches rows where name_en is still null, so it never
// overwrites a seller's own typed English name or a translation a
// previous run already filled in.
router.get('/backfill-product-names', requireAdminViaHeaderOrQuery, async (req, res) => {
  const { data: products, error } = await supabase
    .from('products')
    .select('id, name')
    .is('name_en', null);

  if (error) {
    console.error('backfill-product-names list error:', error.message);
    return res.status(500).json({ error: 'Could not load products.' });
  }

  const results = { total: products.length, translated: 0, failed: [] };

  for (const product of products) {
    const translated = await translateToEnglish(product.name);
    if (!translated) {
      results.failed.push({ id: product.id, name: product.name });
      continue;
    }
    const { error: updateError } = await supabase
      .from('products')
      .update({ name_en: translated })
      .eq('id', product.id);
    if (updateError) {
      results.failed.push({ id: product.id, name: product.name, error: updateError.message });
    } else {
      results.translated += 1;
    }
  }

  res.json(results);
});

// A one-time batch of kids' clothing/footwear listings Michaele asked for
// (Dec 2026) — stock not yet in Herut's hands, hence sale_mode: 'inquiry'
// (no online payment; see that column's comment in schema.sql) rather
// than normal checkout. No image_url on purpose: this endpoint has no way
// to verify an external image URL actually loads, and a broken hotlinked
// image is worse than none — add real photos afterward via the normal
// per-product photo upload in the seller dashboard.
const KIDS_SEED_PRODUCTS = [
  { name: 'ጅንስ ስረ ቆልዑ', name_en: "Kids' Jeans", category: 'apparel', price_cents: 1800 },
  { name: 'ናይ ቆልዑ ስኒከርስ ጫማ', name_en: "Kids' Sneakers", category: 'shoes', price_cents: 2500 },
  { name: 'ናይ ክረምቲ ጃኬት ቆልዑ', name_en: "Kids' Winter Jacket", category: 'apparel', price_cents: 3000 },
  { name: 'ናይ ቆልዑ ሁዲ ሰት', name_en: "Kids' Hoodie Set", category: 'apparel', price_cents: 2200 },
  { name: 'ናይ ዝናብ ጫማ ቆልዑ', name_en: "Kids' Rain Boots", category: 'shoes', price_cents: 1500 },
  { name: 'ናይ ህጻናት ቦዲሱት', name_en: 'Baby Bodysuits', category: 'apparel', price_cents: 1200 },
  { name: 'ናይ ድራር ክዳን ቆልዑ', name_en: "Kids' Party Dress", category: 'apparel', price_cents: 2800 },
  { name: 'ካምቻን ስረን ቆልዑ', name_en: "Kids' Shirt & Trousers Set", category: 'apparel', price_cents: 2000 },
  { name: 'ናይ ቆርበት ጫማ ቆልዑ', name_en: "Kids' Leather Boots", category: 'shoes', price_cents: 3000 },
  { name: 'ናይ ጉልባብ ስዌተር ቆልዑ', name_en: "Kids' Knitted Sweater", category: 'apparel', price_cents: 1800 },
  { name: 'ናይ ቆልዑ ሳንዳል', name_en: "Kids' Sandals", category: 'shoes', price_cents: 1000 },
  { name: 'ናይ ድቃስ ክዳን ቆልዑ', name_en: "Kids' Pyjamas", category: 'apparel', price_cents: 1400 },
];

// POST /api/admin/seed-kids-products?key=<ADMIN_API_KEY>
// body: { sellerEmail }
//
// Adds the fixed batch above for one named seller (looked up by exact
// email — never guessed or hardcoded, so this can't silently attach
// stock to the wrong seller). Run once; safe to re-run only in the
// sense that it will create duplicates if run twice, so don't.
router.post('/seed-kids-products', requireAdminViaHeaderOrQuery, async (req, res) => {
  const sellerEmail = typeof req.body?.sellerEmail === 'string' ? req.body.sellerEmail.trim() : '';
  if (!sellerEmail) {
    return res.status(400).json({ error: 'sellerEmail is required.' });
  }

  const { data: seller, error: sellerError } = await supabase
    .from('sellers')
    .select('id, business_name, email')
    .ilike('email', sellerEmail)
    .maybeSingle();

  if (sellerError || !seller) {
    return res.status(404).json({ error: `No seller found with email ${sellerEmail}.` });
  }

  const rows = KIDS_SEED_PRODUCTS.map((p) => ({
    seller_id: seller.id,
    name: p.name,
    name_en: p.name_en,
    category: p.category,
    audience: 'kids',
    price_cents: p.price_cents,
    currency: 'eur',
    stock: 1,
    sale_mode: 'inquiry',
  }));

  const { data: inserted, error } = await supabase.from('products').insert(rows).select('id, name_en');

  if (error) {
    console.error('seed-kids-products insert error:', error.message);
    return res.status(500).json({ error: 'Could not create the products.' });
  }

  res.json({ seller: seller.business_name, created: inserted.length, products: inserted });
});

module.exports = router;
