// server/lib/require-admin.js
//
// Shared-secret gate for admin-only routes (currently POST
// /api/orders/:id/refund and GET /api/admin/backfill-product-names).
// There's still no full admin login system in this project — this is
// a single shared secret, good enough to keep these routes off the
// public internet, not a substitute for per-admin accounts/roles.
// Nothing in the frontend calls these; they're meant to be used
// directly (curl, a browser for a GET, Postman) by whoever holds
// ADMIN_API_KEY. Compared with a fixed-length check (timingSafeEqual)
// so response timing can't be used to guess the key one byte at a time.

const crypto = require('crypto');

function requireAdmin(req, res, next) {
  const configuredKey = process.env.ADMIN_API_KEY;
  if (!configuredKey) {
    console.error('ADMIN_API_KEY is not set — refusing admin request.');
    return res.status(503).json({ error: 'Admin routes are not configured on this server.' });
  }
  const providedKey = req.get('x-admin-api-key') || '';
  const configured = Buffer.from(configuredKey);
  const provided = Buffer.from(providedKey);
  const isValid =
    configured.length === provided.length && crypto.timingSafeEqual(configured, provided);
  if (!isValid) {
    return res.status(401).json({ error: 'Invalid or missing admin API key.' });
  }
  next();
}

module.exports = { requireAdmin };
