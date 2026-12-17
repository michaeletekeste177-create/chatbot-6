// server/routes/products.js
//
// Public, read-only catalog endpoints. Each product belongs to a
// seller (see supabase/schema.sql); the `sellers` table itself is
// never exposed publicly (it holds Stripe account IDs), so this route
// joins in just `business_name` server-side, using the service-role
// key, and flattens it onto each product as `sellerName`.

const express = require('express');
const { supabase } = require('../config/supabase');
const { sendProductInquiryEmail } = require('../lib/mail');

const router = express.Router();

const MAX_INQUIRY_FIELD_LENGTH = 200;
const MAX_INQUIRY_MESSAGE_LENGTH = 1000;
const MAX_REVIEW_NAME_LENGTH = 100;
const MAX_REVIEW_COMMENT_LENGTH = 1000;

const VALID_CATEGORIES = ['apparel', 'shoes', 'electronics', 'books', 'cosmetics', 'traditional_wear', 'handmade', 'jewelry'];
const VALID_AUDIENCES = ['women', 'men', 'kids', 'unisex'];
const PRODUCT_SELECT = 'id, seller_id, name, name_en, sale_mode, category, audience, price_cents, currency, stock, image_url, image_urls, sellers(business_name, story)';

function flatten(row, reviewStats = {}) {
  if (!row) return row;
  const { sellers, ...rest } = row;
  const stats = reviewStats[row.id] || { avgRating: null, reviewCount: 0 };
  return {
    ...rest,
    sellerName: sellers?.business_name || null,
    sellerStory: sellers?.story || null,
    avgRating: stats.avgRating,
    reviewCount: stats.reviewCount,
  };
}

// Average rating + review count per product, computed on read from the
// `reviews` table rather than stored on `products` — there's no risk of
// the two drifting apart, and at this marketplace's current scale a
// plain grouped read is plenty fast.
async function getReviewStats(productIds) {
  if (!productIds.length) return {};
  const { data, error } = await supabase.from('reviews').select('product_id, rating').in('product_id', productIds);
  if (error || !data) {
    if (error) console.error('review stats error:', error.message);
    return {};
  }
  const totals = {};
  for (const row of data) {
    const t = totals[row.product_id] || { sum: 0, count: 0 };
    t.sum += row.rating;
    t.count += 1;
    totals[row.product_id] = t;
  }
  const stats = {};
  for (const [id, t] of Object.entries(totals)) {
    stats[id] = { avgRating: Math.round((t.sum / t.count) * 10) / 10, reviewCount: t.count };
  }
  return stats;
}

// GET /api/products?category=shoes&audience=women&limit=24&offset=0
//
// The whole body is wrapped in try/catch: an async Express 4 handler
// that throws (rather than resolving to a {data, error} pair, which
// supabase-js normally does, but a genuine network hiccup can still
// reject the promise) would otherwise leave the request hanging with
// no response at all — which looks exactly like a frozen "loading
// products" screen to a visitor, worse than a clean error they could
// at least retry against.
router.get('/', async (req, res) => {
  try {
    const { category, audience, limit = 24, offset = 0 } = req.query;

    if (category && !VALID_CATEGORIES.includes(category)) {
      return res.status(400).json({
        error: `Invalid category. Must be one of: ${VALID_CATEGORIES.join(', ')}`,
      });
    }
    if (audience && !VALID_AUDIENCES.includes(audience)) {
      return res.status(400).json({
        error: `Invalid audience. Must be one of: ${VALID_AUDIENCES.join(', ')}`,
      });
    }

    let query = supabase
      .from('products')
      .select(PRODUCT_SELECT)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .range(Number(offset), Number(offset) + Number(limit) - 1);

    if (category) {
      query = query.eq('category', category);
    }
    if (audience) {
      query = query.in('audience', [audience, 'unisex']);
    }

    const { data, error } = await query;

    if (error) {
      console.error('products list error:', error.message);
      return res.status(500).json({ error: 'Could not load products.' });
    }

    const reviewStats = await getReviewStats(data.map((p) => p.id));
    res.json({ products: data.map((p) => flatten(p, reviewStats)) });
  } catch (err) {
    console.error('products list unexpected error:', err);
    res.status(500).json({ error: 'Could not load products.' });
  }
});

// GET /api/products/:id
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const { data, error } = await supabase
      .from('products')
      .select(PRODUCT_SELECT)
      .eq('id', id)
      .eq('is_active', true)
      .single();

    if (error || !data) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const reviewStats = await getReviewStats([data.id]);
    res.json({ product: flatten(data, reviewStats) });
  } catch (err) {
    console.error('product detail unexpected error:', err);
    res.status(500).json({ error: 'Could not load product.' });
  }
});

// GET /api/products/:id/reviews
router.get('/:id/reviews', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('reviews')
      .select('id, reviewer_name, rating, comment, created_at')
      .eq('product_id', req.params.id)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('reviews list error:', error.message);
      return res.status(500).json({ error: 'Could not load reviews.' });
    }

    res.json({ reviews: data });
  } catch (err) {
    console.error('reviews list unexpected error:', err);
    res.status(500).json({ error: 'Could not load reviews.' });
  }
});

// POST /api/products/:id/reviews
// body: { reviewerName, rating, comment }
//
// No "verified purchase" gate — anyone can leave a rating and comment,
// same as most small marketplaces start out. Validation is therefore
// deliberately strict about what IS accepted (non-empty, bounded
// length, an integer 1–5) even though it doesn't check who's posting;
// server.js also rate-limits this specific route against spam.
router.post('/:id/reviews', async (req, res) => {
  const { reviewerName, rating, comment } = req.body;
  const trimmedName = typeof reviewerName === 'string' ? reviewerName.trim() : '';
  const trimmedComment = typeof comment === 'string' ? comment.trim() : '';
  const numericRating = Number(rating);

  if (!trimmedName || !trimmedComment) {
    return res.status(400).json({ error: 'Name and comment are required.' });
  }
  if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
    return res.status(400).json({ error: 'Rating must be a whole number from 1 to 5.' });
  }
  if (trimmedName.length > MAX_REVIEW_NAME_LENGTH) {
    return res.status(400).json({ error: `Name must be ${MAX_REVIEW_NAME_LENGTH} characters or fewer.` });
  }
  if (trimmedComment.length > MAX_REVIEW_COMMENT_LENGTH) {
    return res.status(400).json({ error: `Comment must be ${MAX_REVIEW_COMMENT_LENGTH} characters or fewer.` });
  }

  const { data: product, error: productError } = await supabase
    .from('products')
    .select('id')
    .eq('id', req.params.id)
    .eq('is_active', true)
    .single();

  if (productError || !product) {
    return res.status(404).json({ error: 'Product not found.' });
  }

  const { data: review, error } = await supabase
    .from('reviews')
    .insert({ product_id: req.params.id, reviewer_name: trimmedName, rating: numericRating, comment: trimmedComment })
    .select('id, reviewer_name, rating, comment, created_at')
    .single();

  if (error || !review) {
    console.error('review insert error:', error?.message);
    return res.status(500).json({ error: 'Could not save your review.' });
  }

  const reviewStats = await getReviewStats([req.params.id]);
  res.status(201).json({ review, ...(reviewStats[req.params.id] || { avgRating: numericRating, reviewCount: 1 }) });
});

// POST /api/products/:id/inquiry
// body: { name, contact, message? }
//
// The "Contact Seller" action for a sale_mode: 'inquiry' listing (see
// that column's comment in schema.sql) — there's no checkout for one
// of these, so this is the only way a buyer's interest ever reaches
// the seller. Sends straight to the seller's own inbox (lib/mail.js);
// this route itself never stores the buyer's contact info anywhere.
router.post('/:id/inquiry', async (req, res) => {
  const { name, contact, message } = req.body;
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  const trimmedContact = typeof contact === 'string' ? contact.trim() : '';
  const trimmedMessage = typeof message === 'string' ? message.trim() : '';

  if (!trimmedName || !trimmedContact) {
    return res.status(400).json({ error: 'name and contact are required.' });
  }
  if (trimmedName.length > MAX_INQUIRY_FIELD_LENGTH || trimmedContact.length > MAX_INQUIRY_FIELD_LENGTH) {
    return res.status(400).json({ error: `name and contact must be ${MAX_INQUIRY_FIELD_LENGTH} characters or fewer.` });
  }
  if (trimmedMessage.length > MAX_INQUIRY_MESSAGE_LENGTH) {
    return res.status(400).json({ error: `message must be ${MAX_INQUIRY_MESSAGE_LENGTH} characters or fewer.` });
  }

  const { data: product, error } = await supabase
    .from('products')
    .select('id, name, sale_mode, sellers(email)')
    .eq('id', req.params.id)
    .eq('is_active', true)
    .single();

  if (error || !product) {
    return res.status(404).json({ error: 'Product not found.' });
  }
  if (product.sale_mode !== 'inquiry' || !product.sellers?.email) {
    return res.status(400).json({ error: 'This product does not accept inquiries.' });
  }

  await sendProductInquiryEmail(
    { email: product.sellers.email },
    { productName: product.name, buyerName: trimmedName, buyerContact: trimmedContact, message: trimmedMessage }
  );

  res.json({ message: 'Your message was sent to the seller.' });
});

module.exports = router;
