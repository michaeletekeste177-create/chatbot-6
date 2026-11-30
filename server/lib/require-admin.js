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

function keysMatch(configuredKey, providedKey) {
  const configured = Buffer.from(configuredKey);
  const provided = Buffer.from(providedKey || '');
  return configured.length === provided.length && crypto.timingSafeEqual(configured, provided);
}

function requireAdmin(req, res, next) {
  const configuredKey = process.env.ADMIN_API_KEY;
  if (!configuredKey) {
    console.error('ADMIN_API_KEY is not set — refusing admin request.');
    return res.status(503).json({ error: 'Admin routes are not configured on this server.' });
  }
  if (!keysMatch(configuredKey, req.get('x-admin-api-key'))) {
    return res.status(401).json({ error: 'Invalid or missing admin API key.' });
  }
  next();
}

// Same secret, same check, but also accepts it as a `?key=` query
// parameter — for a route meant to be triggered by just opening a URL
// in an ordinary browser (no way to set a header from there), where
// the action itself is read-mostly and safe to repeat, unlike the
// refund route above. A query string can end up in server/proxy
// access logs, which header-only requireAdmin avoids — use this only
// for a route where that tradeoff is genuinely fine.
function requireAdminViaHeaderOrQuery(req, res, next) {
  const configuredKey = process.env.ADMIN_API_KEY;
  if (!configuredKey) {
    console.error('ADMIN_API_KEY is not set — refusing admin request.');
    return res.status(503).json({ error: 'Admin routes are not configured on this server.' });
  }
  const providedKey = req.get('x-admin-api-key') || req.query.key;
  if (!keysMatch(configuredKey, providedKey)) {
    return res.status(401).json({ error: 'Invalid or missing admin API key.' });
  }
  next();
}

module.exports = { requireAdmin, requireAdminViaHeaderOrQuery };
