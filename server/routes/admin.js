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

module.exports = router;
