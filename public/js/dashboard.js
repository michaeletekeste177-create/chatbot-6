// public/js/dashboard.js
//
// The seller's product management page. There's no password login in
// this project yet (see supabase/schema.sql's access_token comment),
// so `?sellerId=<id>&token=<access_token>` in this page's own URL is
// the seller's only credential — every API call below sends it back
// to server/routes/seller-products.js, which checks it on every write.

import { API_BASE, CATEGORIES, AUDIENCES, ZOBAS } from './config.js';
import { formatPrice } from './cart.js';
import { showToast, escapeHtml, formatSize } from './ui.js';

function getCreds() {
  const params = new URLSearchParams(window.location.search);
  return { sellerId: params.get('sellerId'), token: params.get('token') };
}

function centsToDollarsInput(cents) {
  return (cents / 100).toFixed(2);
}

function dollarsInputToCents(value) {
  return Math.round(Number(value) * 100);
}

function populateSelects(form) {
  const categorySelect = form.querySelector('select[name="category"]');
  const audienceSelect = form.querySelector('select[name="audience"]');
  categorySelect.innerHTML = CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('');
  audienceSelect.innerHTML = AUDIENCES.map((a) => `<option value="${a.id}">${a.label}</option>`).join('');
}

function renderProducts(listEl, products, { sellerId, token }) {
  if (!products.length) {
    listEl.innerHTML = '<p class="state-message">No products yet — add your first one above.</p>';
    return;
  }
  listEl.innerHTML = products
    .map(
      (product) => `
    <div class="cart-item dashboard-product-row" data-id="${product.id}">
      <div class="cart-item__info">
        <strong>${escapeHtml(product.name)}</strong>
        <span class="cart-item__category">${product.category} · ${product.audience} · stock ${product.stock}${product.is_active ? '' : ' · inactive'}</span>
      </div>
      <div class="cart-item__price">${formatPrice(product.price_cents, product.currency)}</div>
      <div class="cart-item__controls">
        <button type="button" class="btn btn--ghost btn--sm" data-action="edit">Edit</button>
        <button type="button" class="btn btn--ghost btn--sm" data-action="toggle">${product.is_active ? 'Deactivate' : 'Reactivate'}</button>
      </div>
    </div>
  `
    )
    .join('');

  listEl.querySelectorAll('[data-action="edit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('.dashboard-product-row');
      const product = products.find((p) => p.id === row.dataset.id);
      fillFormForEdit(product);
    });
  });
  listEl.querySelectorAll('[data-action="toggle"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('.dashboard-product-row');
      const product = products.find((p) => p.id === row.dataset.id);
      await toggleActive(product, { sellerId, token });
    });
  });
}

let currentProducts = [];

// The in-progress listing's photos, in display order — element 0 is
// the cover photo shown in the product-card grid (see form.image_url,
// kept in sync alongside this on every change). Lives only in memory
// for the duration of editing this one form; loaded fresh from the
// product on edit, cleared on reset.
let currentImageUrls = [];
const MAX_PRODUCT_IMAGES = 8;

function renderImageGallery() {
  const form = document.getElementById('product-form');
  const gallery = document.getElementById('product-image-gallery');
  form.image_url.value = currentImageUrls[0] || '';

  if (!currentImageUrls.length) {
    gallery.innerHTML = '';
    return;
  }
  gallery.innerHTML = currentImageUrls
    .map(
      (url, i) => `
    <div class="product-image-gallery__item${i === 0 ? ' product-image-gallery__item--cover' : ''}">
      <img src="${escapeHtml(url)}" alt="" />
      ${i === 0 ? '<span class="product-image-gallery__badge">Cover</span>' : ''}
      <button type="button" class="product-image-gallery__remove" data-remove-image="${i}" aria-label="Remove photo">×</button>
    </div>
  `
    )
    .join('');

  gallery.querySelectorAll('[data-remove-image]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentImageUrls.splice(Number(btn.dataset.removeImage), 1);
      renderImageGallery();
    });
  });
}

function fillFormForEdit(product) {
  const form = document.getElementById('product-form');
  form.productId.value = product.id;
  form.name.value = product.name;
  form.name_en.value = product.name_en || '';
  form.category.value = product.category;
  form.audience.value = product.audience;
  form.currency.value = product.currency || 'usd';
  form.price.value = centsToDollarsInput(product.price_cents);
  form.stock.value = product.stock;
  form.sale_mode.value = product.sale_mode || 'checkout';
  currentImageUrls = product.image_urls?.length ? [...product.image_urls] : product.image_url ? [product.image_url] : [];
  renderImageGallery();
  document.getElementById('product-form-submit').textContent = 'Save changes';
  document.getElementById('product-form-cancel').hidden = false;
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resetForm() {
  const form = document.getElementById('product-form');
  form.reset();
  form.productId.value = '';
  currentImageUrls = [];
  renderImageGallery();
  document.getElementById('product-form-submit').textContent = 'Add product';
  document.getElementById('product-form-cancel').hidden = true;
}

// Uploads each picked file to Supabase Storage via our own backend (see
// POST /api/seller-products/upload-image) one at a time, appending the
// returned public URL to the in-progress photo list — a seller never
// has to find somewhere else to host a photo or paste a URL themselves.
async function handleImageFileChange(e, { sellerId, token }) {
  const files = Array.from(e.target.files || []).slice(0, MAX_PRODUCT_IMAGES - currentImageUrls.length);
  if (!files.length) return;
  const stateEl = document.getElementById('product-image-state');
  stateEl.hidden = false;

  // Whatever the seller has typed in the Name field so far becomes the
  // image's actual filename (e.g. netela-traditional-dress.jpg) instead
  // of a random id — descriptive filenames are a real, if small, Google
  // Images ranking signal. Falls back to a random name server-side if
  // this is blank (photo added before the name field is filled in).
  const productName = document.getElementById('product-form')?.name?.value?.trim() || '';

  try {
    for (let i = 0; i < files.length; i++) {
      stateEl.textContent = files.length > 1 ? `Uploading photo ${i + 1} of ${files.length}…` : 'Uploading photo…';
      const body = new FormData();
      body.append('sellerId', sellerId);
      body.append('token', token);
      body.append('image', files[i]);
      if (productName) body.append('productName', productName);
      const res = await fetch(`${API_BASE}/seller-products/upload-image`, { method: 'POST', body });
      const result = await res.json().catch(() => ({}));
      if (!res.ok || !result.url) throw new Error(result.error || 'Could not upload the photo.');
      currentImageUrls.push(result.url);
      renderImageGallery();
    }
    stateEl.hidden = true;
  } catch (err) {
    stateEl.textContent = err.message || 'Something went wrong uploading the photo. Please try again.';
  } finally {
    e.target.value = '';
  }
}

async function toggleActive(product, { sellerId, token }) {
  try {
    const res = await fetch(
      product.is_active
        ? `${API_BASE}/seller-products/${product.id}?sellerId=${encodeURIComponent(sellerId)}&token=${encodeURIComponent(token)}`
        : `${API_BASE}/seller-products/${product.id}`,
      product.is_active
        ? { method: 'DELETE' }
        : {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sellerId, token, is_active: true }),
          }
    );
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Update failed');
    showToast(product.is_active ? 'Product deactivated' : 'Product reactivated');
    await loadProducts({ sellerId, token });
  } catch (err) {
    showToast(err.message || 'Something went wrong');
  }
}

async function loadProducts({ sellerId, token }) {
  const listEl = document.getElementById('product-list');
  const res = await fetch(`${API_BASE}/seller-products?sellerId=${encodeURIComponent(sellerId)}&token=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error('Could not load your products.');
  const { products } = await res.json();
  currentProducts = products;
  renderProducts(listEl, products, { sellerId, token });
}

async function handleProductSubmit(e, { sellerId, token }) {
  e.preventDefault();
  const form = e.target;
  const stateEl = document.getElementById('product-form-state');
  const submitBtn = document.getElementById('product-form-submit');
  const productId = form.productId.value;

  const payload = {
    sellerId,
    token,
    name: form.name.value.trim(),
    name_en: form.name_en.value.trim(),
    category: form.category.value,
    audience: form.audience.value,
    currency: form.currency.value,
    price_cents: dollarsInputToCents(form.price.value),
    stock: Number(form.stock.value),
    sale_mode: form.sale_mode.value,
    image_urls: currentImageUrls,
  };

  submitBtn.disabled = true;
  stateEl.hidden = false;
  stateEl.textContent = productId ? 'Saving changes…' : 'Adding product…';

  try {
    const res = await fetch(
      productId ? `${API_BASE}/seller-products/${productId}` : `${API_BASE}/seller-products`,
      {
        method: productId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not save the product.');

    stateEl.hidden = true;
    showToast(productId ? 'Product updated' : 'Product added');
    resetForm();
    await loadProducts({ sellerId, token });
  } catch (err) {
    stateEl.textContent = err.message || 'Something went wrong. Please try again.';
  } finally {
    submitBtn.disabled = false;
  }
}

// Reflects whether the seller has any real way to get paid yet AND, for
// an mNakfa seller, whether Hibretfamily has any way to earn from it —
// an mNakfa sale pays the seller directly (no Stripe commission), so
// that path only counts once the seller is on the paid subscription
// (see the matching gate in server/routes/seller-products.js).
function renderPaymentStatus(seller) {
  const statusEl = document.getElementById('payment-status');
  const noPaymentNotice = document.getElementById('no-payment-notice');
  const subscribeBox = document.getElementById('subscribe-box');
  const productForm = document.getElementById('product-form');
  const isSubscribed = seller.subscription_status === 'active';
  const mnakfaReady = Boolean(seller.mnakfa_number) && isSubscribed;
  const hasPaymentMethod = Boolean(seller.charges_enabled || mnakfaReady);

  const lines = [];
  lines.push(
    `<p><strong>Stripe:</strong> ${seller.charges_enabled ? 'Connected ✓' : 'Not connected — finish onboarding on sell.html'}</p>`
  );
  let mnakfaLine = 'Not set';
  if (seller.mnakfa_number) {
    mnakfaLine = `${escapeHtml(seller.mnakfa_number)} (${escapeHtml(seller.mnakfa_holder_name || 'no name on file')}, ${escapeHtml(seller.mnakfa_zoba || 'no zoba on file')})`;
    mnakfaLine += isSubscribed ? ' ✓' : ' — needs an active subscription before use (see below)';
  }
  lines.push(`<p><strong>mNakfa:</strong> ${mnakfaLine}</p>`);
  lines.push(`<p><strong>Subscription:</strong> ${isSubscribed ? 'Active ✓' : 'Not active'}</p>`);
  statusEl.innerHTML = `<div><h3>Your payment methods</h3>${lines.join('')}</div>`;

  noPaymentNotice.hidden = hasPaymentMethod;
  productForm.hidden = !hasPaymentMethod;
  subscribeBox.hidden = isSubscribed;

  const mnakfaForm = document.getElementById('mnakfa-form');
  if (seller.mnakfa_number) mnakfaForm.mnakfaNumber.value = seller.mnakfa_number;
  if (seller.mnakfa_holder_name) mnakfaForm.mnakfaHolderName.value = seller.mnakfa_holder_name;
  if (seller.mnakfa_zoba) mnakfaForm.mnakfaZoba.value = seller.mnakfa_zoba;

  document.getElementById('story-form').story.value = seller.story || '';
}

async function handleStorySubmit(e, { sellerId, token }) {
  e.preventDefault();
  const form = e.target;
  const stateEl = document.getElementById('story-form-state');
  const submitBtn = form.querySelector('button[type="submit"]');

  submitBtn.disabled = true;
  stateEl.hidden = false;
  stateEl.textContent = 'Saving…';

  try {
    const res = await fetch(`${API_BASE}/sellers/${encodeURIComponent(sellerId)}/story`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, story: form.story.value }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not save your story.');

    stateEl.hidden = true;
    showToast('Story saved');
  } catch (err) {
    stateEl.textContent = err.message || 'Something went wrong. Please try again.';
  } finally {
    submitBtn.disabled = false;
  }
}

async function handleSubscribeClick({ sellerId }) {
  const button = document.getElementById('subscribe-button');
  const stateEl = document.getElementById('subscribe-state');
  button.disabled = true;
  stateEl.hidden = false;
  stateEl.textContent = 'Starting checkout…';

  try {
    const res = await fetch(`${API_BASE}/subscriptions/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellerId }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.url) throw new Error(body.error || 'Could not start the subscription checkout.');
    window.location.href = body.url;
  } catch (err) {
    stateEl.textContent = err.message || 'Something went wrong. Please try again.';
    button.disabled = false;
  }
}

async function handleMnakfaSubmit(e, { sellerId, token }) {
  e.preventDefault();
  const form = e.target;
  const stateEl = document.getElementById('mnakfa-form-state');
  const submitBtn = form.querySelector('button[type="submit"]');

  const mnakfaNumber = form.mnakfaNumber.value.trim();
  const mnakfaHolderName = form.mnakfaHolderName.value.trim();
  const mnakfaZoba = form.mnakfaZoba.value;

  submitBtn.disabled = true;
  stateEl.hidden = false;
  stateEl.textContent = 'Saving…';

  try {
    const res = await fetch(`${API_BASE}/sellers/${encodeURIComponent(sellerId)}/payment-info`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, mnakfaNumber, mnakfaHolderName, mnakfaZoba }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not save your payment details.');

    stateEl.hidden = true;
    showToast('mNakfa details saved');
    const statusRes = await fetch(`${API_BASE}/sellers/${encodeURIComponent(sellerId)}/status`);
    const { seller } = await statusRes.json();
    renderPaymentStatus(seller);
  } catch (err) {
    stateEl.textContent = err.message || 'Something went wrong. Please try again.';
  } finally {
    submitBtn.disabled = false;
  }
}

function renderOrders(listEl, orders) {
  if (!orders.length) {
    listEl.innerHTML = '<p class="state-message">No orders yet.</p>';
    return;
  }
  listEl.innerHTML = orders
    .map((order) => {
      // buyerEmail and deliveryNote are typed by the BUYER at checkout,
      // then rendered here in the SELLER's dashboard — without
      // escaping, a crafted value would run as script in the seller's
      // own logged-in session (their access_token sits right in this
      // page's URL), not just the buyer's own browser.
      const itemsSummary = order.items.map((item) => `${escapeHtml(item.name)} × ${item.quantity}`).join(', ');
      const address = order.deliveryAddress
        ? `<span class="cart-item__category"><strong>Ship to:</strong> ${escapeHtml(order.deliveryAddress)}</span>`
        : '<span class="cart-item__category">⚠ No shipping address on file</span>';
      const delivery = order.requestedDeliveryAt
        ? `<span class="cart-item__category">Requested delivery: ${new Date(order.requestedDeliveryAt).toLocaleString()}</span>`
        : '';
      const note = order.deliveryNote
        ? `<span class="cart-item__category">Note: ${escapeHtml(order.deliveryNote)}</span>`
        : '';
      const sizeSummary = formatSize(order);
      const size = sizeSummary
        ? `<span class="cart-item__category"><strong>Size:</strong> ${escapeHtml(sizeSummary)}</span>`
        : '';
      // Manual payment confirmation for mNakfa orders — there's no
      // Stripe webhook for this path, so the seller confirms it
      // themselves once they've verified the mNakfa transfer (see the
      // mark-paid route in server/routes/seller-orders.js). Nothing
      // shown for a Stripe order — its status is already accurate.
      const payStatus =
        order.isMnakfa && order.status === 'pending'
          ? `<button type="button" class="btn btn--ghost btn--sm" data-pay-order="${order.id}">Mark as paid (mNakfa)</button>`
          : '';
      // Manual delivery-confirmation status, mainly for orders paid
      // outside Stripe (mNakfa) where there's no webhook to update
      // anything automatically — see server/routes/seller-orders.js.
      let shipStatus;
      if (order.receivedAt) {
        shipStatus = '<span class="cart-item__category">✅ Buyer confirmed receipt</span>';
      } else if (order.shippedAt) {
        shipStatus = '<span class="cart-item__category">📦 Marked shipped — awaiting buyer confirmation</span>';
      } else {
        shipStatus = `<button type="button" class="btn btn--ghost btn--sm" data-ship-order="${order.id}">Mark as shipped</button>`;
      }
      return `
    <div class="cart-item dashboard-product-row">
      <div class="cart-item__info">
        <strong>${itemsSummary || 'Order'}</strong>
        <span class="cart-item__category">Status: ${order.status}${order.buyerEmail ? ` · ${escapeHtml(order.buyerEmail)}` : ''}</span>
        ${address}
        ${size}
        ${delivery}
        ${note}
        ${payStatus}
        ${shipStatus}
      </div>
      <div class="cart-item__price">${formatPrice(order.totalCents, order.currency)}</div>
    </div>
  `;
    })
    .join('');
}

async function loadOrders({ sellerId, token }) {
  const listEl = document.getElementById('order-list');
  const res = await fetch(`${API_BASE}/seller-orders?sellerId=${encodeURIComponent(sellerId)}&token=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error('Could not load your orders.');
  const { orders } = await res.json();
  renderOrders(listEl, orders);

  if (!listEl.dataset.shipHandlerBound) {
    listEl.dataset.shipHandlerBound = 'true';
    listEl.addEventListener('click', async (e) => {
      const payBtn = e.target.closest('[data-pay-order]');
      const shipBtn = e.target.closest('[data-ship-order]');
      const btn = payBtn || shipBtn;
      if (!btn) return;
      btn.disabled = true;
      const orderId = payBtn ? payBtn.dataset.payOrder : shipBtn.dataset.shipOrder;
      const action = payBtn ? 'mark-paid' : 'ship';
      try {
        const res = await fetch(`${API_BASE}/seller-orders/${encodeURIComponent(orderId)}/${action}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sellerId, token }),
        });
        if (!res.ok) throw new Error(payBtn ? 'Could not mark this order as paid.' : 'Could not mark this order as shipped.');
        showToast(payBtn ? 'Marked as paid — the buyer has been notified.' : 'Marked as shipped — the buyer has been notified.');
        await loadOrders({ sellerId, token });
      } catch (err) {
        showToast(err.message || 'Something went wrong.');
        btn.disabled = false;
      }
    });
  }
}

async function init() {
  const yearEl = document.getElementById('current-year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  const { sellerId, token } = getCreds();
  const statusMessage = document.getElementById('dashboard-status-message');
  const linkBox = document.getElementById('dashboard-link-box');
  const content = document.getElementById('dashboard-content');

  if (!sellerId || !token) {
    statusMessage.textContent =
      "This page needs the dashboard link you were shown when you registered — the one with ?sellerId= and &token= in the address. Lost it? There's no self-serve recovery yet; contact michaeletekeste177@gmail.com.";
    return;
  }

  linkBox.hidden = false;
  document.getElementById('dashboard-link-text').textContent = window.location.href;
  document.getElementById('copy-dashboard-link').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast('Link copied');
    } catch {
      showToast('Could not copy — select and copy the link manually.');
    }
  });

  const form = document.getElementById('product-form');
  populateSelects(form);
  form.addEventListener('submit', (e) => handleProductSubmit(e, { sellerId, token }));
  document.getElementById('product-form-cancel').addEventListener('click', resetForm);
  document.getElementById('product-image-file').addEventListener('change', (e) => handleImageFileChange(e, { sellerId, token }));

  const mnakfaZobaSelect = document.querySelector('#mnakfa-form select[name="mnakfaZoba"]');
  mnakfaZobaSelect.innerHTML = ZOBAS.map((z) => `<option value="${z}">${z}</option>`).join('');
  document.getElementById('mnakfa-form').addEventListener('submit', (e) => handleMnakfaSubmit(e, { sellerId, token }));
  document.getElementById('subscribe-button').addEventListener('click', () => handleSubscribeClick({ sellerId }));
  document.getElementById('story-form').addEventListener('submit', (e) => handleStorySubmit(e, { sellerId, token }));

  try {
    const statusRes = await fetch(`${API_BASE}/sellers/${encodeURIComponent(sellerId)}/status`);
    if (!statusRes.ok) throw new Error('not found');
    const { seller } = await statusRes.json();
    document.getElementById('dashboard-heading').textContent = `Welcome back, ${seller.business_name}`;
    statusMessage.textContent = seller.charges_enabled
      ? 'Payouts are enabled — products you add below can be purchased right away.'
      : 'Stripe onboarding is still incomplete, so your products will show in the catalog but cannot be checked out yet. Return to sell.html to finish onboarding.';

    content.hidden = false;
    renderPaymentStatus(seller);
    await loadProducts({ sellerId, token });
    await loadOrders({ sellerId, token });
  } catch (err) {
    statusMessage.textContent = 'Could not reach the Hibretfamily backend, or this link is invalid — connect the backend (see README) and confirm your sellerId/token.';
  }
}

document.addEventListener('DOMContentLoaded', init);
