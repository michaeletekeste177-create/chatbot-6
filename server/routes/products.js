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

const VALID_CATEGORIES = ['apparel', 'shoes', 'electronics', 'books', 'cosmetics', 'traditional_wear', 'handmade', 'jewelry'];
const VALID_AUDIENCES = ['women', 'men', 'kids', 'unisex'];
const PRODUCT_SELECT = 'id, seller_id, name, name_en, sale_mode, category, audience, price_cents, currency, stock, image_url, image_urls, sellers(business_name, story)';

function flatten(row) {
  if (!row) return row;
  const { sellers, ...rest } = row;
  return { ...rest, sellerName: sellers?.business_name || null, sellerStory: sellers?.story || null };
}

// GET /api/products?category=shoes&audience=women&limit=24&offset=0
router.get('/', async (req, res) => {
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

  res.json({ products: data.map(flatten) });
});

// GET /api/products/:id
router.get('/:id', async (req, res) => {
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

  res.json({ product: flatten(data) });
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
