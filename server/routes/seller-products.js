// server/routes/seller-products.js
//
// Lets a seller manage their own product listings after registration.
// There is no password login anywhere in this project yet, so the
// `access_token` a seller was shown once at registration (see
// routes/sellers.js) IS their credential — every write here requires
// it, checked against the matching `sellers.id`. Treat this the same
// way you'd treat a password: it must never appear in a public GET
// /api/products response (it doesn't — see routes/products.js) and a
// seller who loses it has no self-serve recovery yet (see README).

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { supabase } = require('../config/supabase');
const { translateToEnglish } = require('../lib/translate');

const router = express.Router();

// Product photos are kept in memory just long enough to forward to
// Supabase Storage, never written to disk — this process is stateless
// and could be killed/restarted between requests. 5MB covers a real
// phone photo; the upload route below also checks it's actually an
// image before accepting it.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const PRODUCT_IMAGE_BUCKET = 'product-images';

const VALID_CATEGORIES = ['apparel', 'shoes', 'electronics', 'books', 'cosmetics', 'traditional_wear', 'handmade', 'jewelry'];
const VALID_AUDIENCES = ['women', 'men', 'kids', 'unisex'];
// Real, freely-convertible currencies only — Stripe settles in whichever
// the seller picks. This is deliberately NOT where Nakfa would go: Nakfa
// isn't freely convertible and Stripe has no presence in Eritrea at all,
// so that side stays the separate manual mNakfa contact instead (see the
// payment-method gate above and the mnakfa_number comment in schema.sql).
const VALID_CURRENCIES = ['usd', 'eur'];
// A listing's own photo gallery, not a general file dump — keeps a
// seller from pasting in dozens of unrelated images (and keeps the
// quick-view gallery UI from needing to scroll forever).
const MAX_PRODUCT_IMAGES = 8;

async function verifySeller(sellerId, token) {
  if (!sellerId || !token) return null;
  const { data: seller, error } = await supabase
    .from('sellers')
    .select('id, business_name, access_token, charges_enabled, mnakfa_number, subscription_status')
    .eq('id', sellerId)
    .single();
  if (error || !seller || seller.access_token !== token) return null;
  return seller;
}

// A seller needs some real way to actually get paid before they can
// list anything — either Stripe (charges_enabled, for sellers with a
// Stripe-supported bank account) or the manual mNakfa contact (for
// sellers who don't — see the mnakfa_number comment in schema.sql).
// Shown in both languages since it blocks the seller's own action.
const NO_PAYMENT_METHOD_ERROR =
  'You need a payment method before listing a product — finish Stripe onboarding or add your mNakfa number in Payment Settings. / ' +
  'ንብረት ቅድሚ ምስቃልካ፡ ናይ ክፍሊት መገዲ ከድልየካ እዩ — ናይ Stripe ምዝገባ ወድእ ወይ ኣብ "Payment Settings" ናይ mNakfa ቁጽርኻ ኣእቱ።';

// A Stripe sale pays Hibretfamily its commission automatically (see
// checkout.js's commissionCents), but an mNakfa sale pays the seller
// directly — Hibretfamily has no way to collect anything from it (mNakfa
// has no API, see checkout.js's comment on the mNakfa path). So an
// mNakfa-only seller (no Stripe) must be on the paid subscription
// instead, as the platform's only way to earn anything from them.
const MNAKFA_NEEDS_SUBSCRIPTION_ERROR =
  'Since mNakfa sales have no way to pay Hibretfamily a commission, an mNakfa-only seller needs an active subscription before listing a product — see Payment Settings. / ' +
  'ናይ mNakfa ሽያጣት ንHibretfamily ኮምሽን ዝኸፍሉሉ መገዲ ስለ ዘይብሎም፡ ብmNakfa ጥራይ ዝሰርሕ ሽያጣይ ንብረት ቅድሚ ምስቃሉ ንጡፍ ምዝገባ (subscription) ከድልዮ እዩ — ኣብ "Payment Settings" ርአ።';

function hasPaymentMethod(seller) {
  if (seller.charges_enabled) return true;
  if (seller.mnakfa_number) return seller.subscription_status === 'active';
  return false;
}

function validateProductFields(body, { partial = false } = {}) {
  const errors = [];
  const fields = {};

  if (!partial || body.name !== undefined) {
    if (!body.name || typeof body.name !== 'string') errors.push('name is required.');
    else fields.name = body.name;
  }
  // Optional English name shown instead of `name` when a buyer has the
  // storefront set to English (see public/js/main.js localizedName). A
  // seller's own typed text always wins; leaving it blank (`null` here)
  // instead gets a best-effort auto-translation filled in just below,
  // by fillAutoTranslatedName — not here, since this function has no
  // business making a network call.
  if (body.name_en !== undefined) {
    const trimmed = typeof body.name_en === 'string' ? body.name_en.trim() : '';
    fields.name_en = trimmed || null;
  }
  // 'inquiry' items skip Stripe/mNakfa checkout entirely — see sale_mode's
  // comment in schema.sql. Defaults to 'checkout' via the DB column
  // default, so a normal listing never has to think about this at all.
  if (body.sale_mode !== undefined) {
    if (!['checkout', 'inquiry'].includes(body.sale_mode)) {
      errors.push("sale_mode must be 'checkout' or 'inquiry'.");
    } else {
      fields.sale_mode = body.sale_mode;
    }
  }
  if (!partial || body.category !== undefined) {
    if (!VALID_CATEGORIES.includes(body.category)) errors.push(`category must be one of: ${VALID_CATEGORIES.join(', ')}`);
    else fields.category = body.category;
  }
  if (!partial || body.audience !== undefined) {
    const audience = body.audience || 'unisex';
    if (!VALID_AUDIENCES.includes(audience)) errors.push(`audience must be one of: ${VALID_AUDIENCES.join(', ')}`);
    else fields.audience = audience;
  }
  if (!partial || body.price_cents !== undefined) {
    const price = Number(body.price_cents);
    if (!Number.isInteger(price) || price < 0) errors.push('price_cents must be a non-negative integer.');
    else fields.price_cents = price;
  }
  if (body.currency !== undefined) {
    const currency = String(body.currency).toLowerCase();
    if (!VALID_CURRENCIES.includes(currency)) errors.push(`currency must be one of: ${VALID_CURRENCIES.join(', ')}`);
    else fields.currency = currency;
  }
  if (!partial || body.stock !== undefined) {
    const stock = Number(body.stock);
    if (!Number.isInteger(stock) || stock < 0) errors.push('stock must be a non-negative integer.');
    else fields.stock = stock;
  }
  // image_urls is the new source of truth for a listing's photos (see
  // the schema.sql comment); image_url is kept in sync as its first
  // element so older reads of the single field (the product-card grid
  // thumbnail) keep working. A bare image_url with no image_urls still
  // works too, for any caller that hasn't moved to the gallery field.
  if (body.image_urls !== undefined) {
    if (!Array.isArray(body.image_urls) || !body.image_urls.every((u) => typeof u === 'string')) {
      errors.push('image_urls must be an array of URL strings.');
    } else if (body.image_urls.length > MAX_PRODUCT_IMAGES) {
      errors.push(`image_urls can hold at most ${MAX_PRODUCT_IMAGES} photos.`);
    } else {
      const urls = body.image_urls.map((u) => u.trim()).filter(Boolean);
      fields.image_urls = urls;
      fields.image_url = urls[0] || null;
    }
  } else if (body.image_url !== undefined) {
    fields.image_url = body.image_url || null;
  }
  if (body.is_active !== undefined) fields.is_active = !!body.is_active;

  return { errors, fields };
}

// Fills `fields.name_en` from a best-effort auto-translation when the
// seller left "Name in English" blank and a `name` is actually being
// set — never overwrites a value the seller typed in themselves
// (validateProductFields already turned a blank field into `null` and
// a seller-typed one into that exact text, so `null` here only ever
// means "seller left this blank").
async function fillAutoTranslatedName(fields) {
  if (fields.name && fields.name_en === null) {
    fields.name_en = await translateToEnglish(fields.name);
  }
}

// GET /api/seller-products?sellerId=&token=
// Lists every product this seller owns, active or not — the
// dashboard, not the public storefront (which only ever sees active
// products via GET /api/products).
router.get('/', async (req, res) => {
  const seller = await verifySeller(req.query.sellerId, req.query.token);
  if (!seller) return res.status(401).json({ error: 'Invalid seller credentials.' });

  const { data, error } = await supabase
    .from('products')
    .select('id, name, name_en, sale_mode, category, audience, price_cents, currency, stock, image_url, image_urls, is_active, created_at')
    .eq('seller_id', seller.id)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('seller-products list error:', error.message);
    return res.status(500).json({ error: 'Could not load your products.' });
  }
  res.json({ products: data });
});

// POST /api/seller-products/upload-image
// multipart/form-data: { sellerId, token, image: <file> }
//
// Lets a seller upload a product photo straight from their phone
// instead of needing to host it somewhere else first and paste a URL.
// Stored in Supabase Storage (not this server's own disk — Render's
// filesystem is ephemeral) under the seller's own id, so one seller's
// uploads can never collide with or overwrite another's. Returns the
// public URL the product form then saves as image_url, same as if the
// seller had pasted one in themselves.
router.post('/upload-image', upload.single('image'), async (req, res) => {
  const { sellerId, token, productName } = req.body;
  const seller = await verifySeller(sellerId, token);
  if (!seller) return res.status(401).json({ error: 'Invalid seller credentials.' });

  if (!req.file) return res.status(400).json({ error: 'No image file was uploaded.' });
  if (!req.file.mimetype.startsWith('image/')) {
    return res.status(400).json({ error: 'That file is not an image.' });
  }

  const extension = (req.file.originalname.match(/\.[a-zA-Z0-9]+$/) || ['.jpg'])[0];
  // A descriptive filename (e.g. netela-traditional-dress-f3a1.jpg) over a
  // bare random id is a small, real Google Images SEO signal; the slug
  // keeps only latin letters/digits since product names are often
  // Tigrinya/Ge'ez script, which wouldn't survive into a URL anyway. The
  // short random suffix still guarantees no collision between sellers or
  // between two photos of the same product.
  const slug = (productName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const uniquePart = crypto.randomUUID().slice(0, 8);
  const filename = slug ? `${slug}-${uniquePart}` : crypto.randomUUID();
  const path = `${seller.id}/${filename}${extension}`;

  const { error: uploadError } = await supabase.storage
    .from(PRODUCT_IMAGE_BUCKET)
    .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });

  if (uploadError) {
    console.error('product image upload failed:', uploadError.message);
    return res.status(500).json({ error: 'Could not upload the image. Please try again.' });
  }

  const { data } = supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(path);
  res.json({ url: data.publicUrl });
});

// POST /api/seller-products
// body: { sellerId, token, name, category, audience, price_cents, stock, image_url }
router.post('/', async (req, res) => {
  const { sellerId, token } = req.body;
  const seller = await verifySeller(sellerId, token);
  if (!seller) return res.status(401).json({ error: 'Invalid seller credentials.' });
  if (!hasPaymentMethod(seller)) {
    const error = seller.mnakfa_number ? MNAKFA_NEEDS_SUBSCRIPTION_ERROR : NO_PAYMENT_METHOD_ERROR;
    return res.status(403).json({ error });
  }

  const { errors, fields } = validateProductFields(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  await fillAutoTranslatedName(fields);

  const { data, error } = await supabase
    .from('products')
    .insert({ ...fields, seller_id: seller.id })
    .select()
    .single();

  if (error) {
    console.error('seller-products create error:', error.message);
    return res.status(500).json({ error: 'Could not create the product.' });
  }
  res.status(201).json({ product: data });
});

// PATCH /api/seller-products/:id
// body: { sellerId, token, ...any subset of the product fields }
router.patch('/:id', async (req, res) => {
  const { sellerId, token } = req.body;
  const seller = await verifySeller(sellerId, token);
  if (!seller) return res.status(401).json({ error: 'Invalid seller credentials.' });

  const { errors, fields } = validateProductFields(req.body, { partial: true });
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  if (Object.keys(fields).length === 0) return res.status(400).json({ error: 'No valid fields to update.' });
  await fillAutoTranslatedName(fields);

  const { data, error } = await supabase
    .from('products')
    .update(fields)
    .eq('id', req.params.id)
    .eq('seller_id', seller.id) // scoped: can't touch another seller's product by guessing an id
    .select()
    .single();

  if (error || !data) {
    return res.status(404).json({ error: 'Product not found.' });
  }
  res.json({ product: data });
});

// DELETE /api/seller-products/:id?sellerId=&token=
// Soft-delete: flips is_active to false rather than removing the row,
// since order_items may still reference it (see schema.sql).
router.delete('/:id', async (req, res) => {
  const seller = await verifySeller(req.query.sellerId, req.query.token);
  if (!seller) return res.status(401).json({ error: 'Invalid seller credentials.' });

  const { data, error } = await supabase
    .from('products')
    .update({ is_active: false })
    .eq('id', req.params.id)
    .eq('seller_id', seller.id)
    .select()
    .single();

  if (error || !data) {
    return res.status(404).json({ error: 'Product not found.' });
  }
  res.json({ product: data });
});

module.exports = router;
