// public/js/main.js
//
// Wires config + cart + catalog + generic UI helpers together and
// renders the actual product markup. This is the only module that
// knows both the DOM structure of index.html and the shape of
// product data.
//
// Hibretfamily is a multi-vendor marketplace: every product belongs
// to a seller, and checkout is a single Stripe destination charge, so
// a cart can only ever hold one seller's items at a time (see
// public/js/cart.js). Checkout hands off to Stripe's own hosted page;
// nothing here ever sees a card number.

import { API_BASE, CATEGORIES, DEPARTMENTS } from './config.js';
import { Cart, formatPrice } from './cart.js';
import { fetchProducts, getProductById, updateCachedProductStats } from './catalog.js';
import { t, getLang, initLanguageToggle } from './i18n.js';
import {
  initHeaderScroll,
  initMobileNav,
  initDrawer,
  initModal,
  initScrollReveal,
  initHeroSlider,
  initBackToTop,
  showToast,
  escapeHtml,
} from './ui.js';

const cart = new Cart();
let activeCategory = '';
let activeAudience = '';

const el = {
  grid: document.getElementById('product-grid'),
  gridState: document.getElementById('grid-state'),
  categoryPills: document.getElementById('category-pills'),
  audiencePills: document.getElementById('audience-pills'),
  cartItems: document.getElementById('cart-items'),
  cartTotal: document.getElementById('cart-total'),
  cartCount: document.querySelectorAll('.cart-count'),
  checkoutBtn: document.getElementById('checkout-button'),
  checkoutState: document.getElementById('checkout-state'),
  deliveryDateTime: document.getElementById('delivery-date-time'),
  deliveryNote: document.getElementById('delivery-note'),
  deliveryAddress: document.getElementById('delivery-address'),
  sizeStandard: document.getElementById('size-standard'),
  sizeWaist: document.getElementById('size-waist'),
  sizeChest: document.getElementById('size-chest'),
  sizeHip: document.getElementById('size-hip'),
  sizeHeight: document.getElementById('size-height'),
  sizeShoe: document.getElementById('size-shoe'),
  buyerEmail: document.getElementById('buyer-email'),
  buyerPhone: document.getElementById('buyer-phone'),
  mnakfaNotice: document.getElementById('cart-mnakfa-notice'),
  quickView: document.getElementById('quick-view-body'),
  searchForm: document.getElementById('search-form'),
  searchInput: document.getElementById('search-input'),
  searchResults: document.getElementById('search-results'),
  newsletterForm: document.getElementById('newsletter-form'),
  yearEl: document.getElementById('current-year'),
};

// ---------------------------------------------------------------------
// Label helpers (translated where we have a mapping, raw fallback)
// ---------------------------------------------------------------------

function categoryIconSvg(category) {
  const meta = CATEGORIES.find((c) => c.id === category);
  const icon = meta?.icon || 'shirt';
  return `<svg class="icon" aria-hidden="true"><use href="#icon-${icon}"></use></svg>`;
}

function categoryLabel(category) {
  return t(`cat_${category}`);
}

function audienceLabel(audience) {
  if (!audience) return '';
  return t(`aud_${audience}`);
}

// ---------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------

// A seller writes `name` in whatever script they're comfortable with
// (usually Tigrinya/Ge'ez) and can optionally add `name_en` for buyers
// who switch the storefront language — this is the one place that
// decides which one a buyer actually sees, so every render path (grid
// card, quick view, cart, toast) calls this instead of reading
// `product.name` directly.
function localizedName(product) {
  return (getLang() === 'en' && product.name_en) ? product.name_en : product.name;
}

// Shown instantly while products are being fetched — a shimmer skeleton
// rather than a blank "Loading…" screen, so visitors (and crawlers) see
// grid-shaped content on first paint instead of empty space.
function skeletonGridHTML(count = 8) {
  const card = '<article class="product-card product-card--skeleton"><div class="product-card__media"></div><div class="product-card__body"><span class="skeleton-line skeleton-line--sm"></span><span class="skeleton-line"></span><span class="skeleton-line skeleton-line--sm"></span></div></article>';
  return card.repeat(count);
}

// A compact "4.8 ★ (23)" summary — blank string when a product has no
// reviews yet, so callers can just drop it into a template literal
// without an extra conditional at every call site.
function ratingSummaryHTML(product) {
  if (!product.reviewCount) return '';
  return `<span class="rating-summary"><span class="rating-summary__star" aria-hidden="true">★</span> ${product.avgRating.toFixed(1)} <span class="rating-summary__count">(${product.reviewCount})</span></span>`;
}

function productCardHTML(product) {
  const audienceTag = product.audience && product.audience !== 'unisex' ? audienceLabel(product.audience) : '';
  const name = escapeHtml(localizedName(product));
  const sellerName = escapeHtml(product.sellerName);
  return `
    <article class="product-card" data-reveal>
      <button class="product-card__media" data-quick-view="${product.id}" aria-label="Quick view ${name}">
        ${
          product.image_url
            ? `<img src="${escapeHtml(product.image_url)}" alt="${name}" loading="lazy" decoding="async" />`
            : `<span class="product-card__placeholder product-card__placeholder--${product.category}">${categoryIconSvg(product.category)}</span>`
        }
        ${audienceTag ? `<span class="product-card__audience">${audienceTag}</span>` : ''}
        <span class="product-card__quickview">Quick view</span>
      </button>
      <div class="product-card__body">
        <span class="product-card__category">${categoryLabel(product.category)}</span>
        <h3 class="product-card__name">${name}</h3>
        ${product.sellerName ? `<span class="product-card__seller">${sellerName}</span>` : ''}
        ${ratingSummaryHTML(product)}
        <div class="product-card__row">
          <span class="price-tag">${formatPrice(product.price_cents, product.currency)}</span>
          ${
            product.sale_mode === 'inquiry'
              ? `<button class="btn btn--ghost btn--sm" data-quick-view="${product.id}">${t('contact_seller')}</button>`
              : `<button class="btn btn--icon btn--add" data-add-to-cart="${product.id}" aria-label="${t('add_to_cart')}: ${name}">
            <svg class="icon" aria-hidden="true"><use href="#icon-cart"></use></svg>
          </button>`
          }
        </div>
      </div>
    </article>
  `;
}

async function renderGrid() {
  if (!el.grid) return;
  el.grid.setAttribute('aria-busy', 'true');
  el.gridState.hidden = true;
  // Stays up as the shimmer skeleton for the whole fetch, including
  // catalog.js's own internal retries — nothing alarming is shown
  // unless every retry has genuinely been exhausted below.
  el.grid.innerHTML = skeletonGridHTML();

  let products;
  try {
    products = await fetchProducts({ category: activeCategory, audience: activeAudience });
  } catch (err) {
    console.error('[Hibretfamily] Could not load products:', err.message);
    el.gridState.innerHTML = `${escapeHtml(t('catalog_error'))} <button type="button" class="link-btn" data-retry-grid>${escapeHtml(t('catalog_retry'))}</button>`;
    el.gridState.hidden = false;
    el.grid.innerHTML = '';
    el.grid.setAttribute('aria-busy', 'false');
    return;
  }

  if (products.length === 0) {
    el.gridState.textContent = t('catalog_empty');
    el.gridState.hidden = false;
    el.grid.innerHTML = '';
    el.grid.setAttribute('aria-busy', 'false');
    return;
  }

  el.gridState.hidden = true;
  el.grid.innerHTML = products.map(productCardHTML).join('');
  el.grid.setAttribute('aria-busy', 'false');
  initScrollReveal();
}

function renderCategoryTiles() {
  const container = document.getElementById('category-tiles');
  if (!container) return;
  container.innerHTML = DEPARTMENTS.map(
    (d) => `
    <a class="category-tile category-tile--${d.id} dept-link" href="#shop" data-category="${d.category}" data-audience="${d.audience}" data-reveal>
      <span class="category-tile__icon">${categoryIconSvg(d.category || 'apparel')}</span>
      <span class="category-tile__text">
        <span class="category-tile__label">${t(d.labelKey)}</span>
        <span class="category-tile__blurb">${t(d.blurbKey)}</span>
      </span>
      <span class="category-tile__cta">Shop now <svg class="icon icon--sm"><use href="#icon-arrow-right"></use></svg></span>
    </a>
  `
  ).join('');
}

function renderAdBannerCategories() {
  const container = document.getElementById('ad-banner-categories');
  if (!container) return;
  container.innerHTML = DEPARTMENTS.map(
    (d) => `
    <a class="ad-banner__chip dept-link" href="#shop" data-category="${d.category}" data-audience="${d.audience}">
      ${categoryIconSvg(d.category || 'apparel')}
      <span>${t(d.labelKey)}</span>
    </a>
  `
  ).join('');
}

function renderCart() {
  el.cartCount.forEach((elm) => (elm.textContent = String(cart.count)));

  if (cart.items.length === 0) {
    el.cartItems.innerHTML = '<p class="state-message">Your cart is empty. Start shopping to add items.</p>';
    el.checkoutBtn.disabled = true;
  } else {
    el.cartItems.innerHTML = `
      ${cart.items[0]?.sellerName ? `<p class="cart-drawer__seller">Seller: <strong>${escapeHtml(cart.items[0].sellerName)}</strong></p>` : ''}
      ${cart.items
        .map(
          (item) => `
      <div class="cart-item">
        <div class="cart-item__info">
          <strong>${escapeHtml(item.name)}</strong>
          <span class="cart-item__category">${categoryLabel(item.category)}</span>
        </div>
        <div class="cart-item__controls">
          <button class="qty-btn" data-qty="-1" data-id="${item.productId}" aria-label="Decrease quantity">−</button>
          <span>${item.quantity}</span>
          <button class="qty-btn" data-qty="1" data-id="${item.productId}" aria-label="Increase quantity">+</button>
        </div>
        <div class="cart-item__price">${formatPrice(item.price_cents * item.quantity, item.currency)}</div>
        <button class="cart-item__remove" data-remove="${item.productId}" aria-label="Remove ${escapeHtml(item.name)}">
          <svg class="icon icon--sm" aria-hidden="true"><use href="#icon-close"></use></svg>
        </button>
      </div>
    `
        )
        .join('')}
    `;
    el.checkoutBtn.disabled = false;
  }

  el.cartTotal.textContent = formatPrice(cart.totalCents, cart.currency);
}

function renderQuickView(product) {
  if (!el.quickView) return;
  const audienceTag = audienceLabel(product.audience);
  const name = escapeHtml(localizedName(product));
  const photos = product.image_urls?.length ? product.image_urls : product.image_url ? [product.image_url] : [];
  const mainMedia = photos.length
    ? `<img src="${escapeHtml(photos[0])}" alt="${name}" decoding="async" />`
    : `<span class="product-card__placeholder product-card__placeholder--${product.category}">${categoryIconSvg(product.category)}</span>`;
  const thumbs =
    photos.length > 1
      ? `<div class="quick-view__thumbs">${photos
          .map(
            (url, i) => `<button type="button" class="quick-view__thumb${i === 0 ? ' quick-view__thumb--active' : ''}" data-gallery-thumb="${i}"><img src="${escapeHtml(url)}" alt="" /></button>`
          )
          .join('')}</div>`
      : '';
  el.quickView.innerHTML = `
    <div class="quick-view__media">
      <div class="quick-view__media-main">${mainMedia}</div>
      ${thumbs}
    </div>
    <div class="quick-view__info">
      <span class="product-card__category">${categoryLabel(product.category)}${audienceTag && product.audience !== 'unisex' ? ` · ${audienceTag}` : ''}</span>
      <h2>${name}</h2>
      ${product.sellerName ? `<p class="quick-view__seller">Sold by <strong>${escapeHtml(product.sellerName)}</strong></p>` : ''}
      ${product.sellerStory ? `<p class="quick-view__seller-story">${escapeHtml(product.sellerStory)}</p>` : ''}
      <p class="price-tag price-tag--lg">${formatPrice(product.price_cents, product.currency)}</p>
      ${
        product.sale_mode === 'inquiry'
          ? `<p class="quick-view__inquiry-note">${t('inquiry_payment_note')}</p>
             <form class="seller-form quick-view__inquiry-form" data-inquiry-form="${product.id}">
               <input type="text" name="inquiryName" placeholder="${t('inquiry_form_name')}" required maxlength="200" />
               <input type="text" name="inquiryContact" placeholder="${t('inquiry_form_contact')}" required maxlength="200" />
               <textarea name="inquiryMessage" placeholder="${t('inquiry_form_message')}" rows="2" maxlength="1000"></textarea>
               <button class="btn btn--primary" type="submit">${t('contact_seller')}</button>
               <p class="quick-view__inquiry-state" hidden></p>
             </form>`
          : `<button class="btn btn--primary" data-add-to-cart="${product.id}" data-close-modal>${t('add_to_cart')}</button>`
      }
    </div>
    <div class="quick-view__reviews" data-reviews-section="${product.id}">
      <h3>${t('reviews_heading')}</h3>
      <div class="quick-view__reviews-summary" data-reviews-summary>${ratingSummaryHTML(product)}</div>
      <div class="quick-view__reviews-list" data-reviews-list>
        <p class="state-message">${t('reviews_loading')}</p>
      </div>
      <form class="review-form" data-review-form="${product.id}">
        <h4>${t('review_form_heading')}</h4>
        <input type="text" name="reviewerName" placeholder="${t('review_form_name')}" maxlength="100" required />
        <fieldset class="star-rating" aria-label="${t('review_form_rating')}">
          <input type="radio" id="review-star-5" name="rating" value="5" required /><label for="review-star-5" title="5">★</label>
          <input type="radio" id="review-star-4" name="rating" value="4" required /><label for="review-star-4" title="4">★</label>
          <input type="radio" id="review-star-3" name="rating" value="3" required /><label for="review-star-3" title="3">★</label>
          <input type="radio" id="review-star-2" name="rating" value="2" required /><label for="review-star-2" title="2">★</label>
          <input type="radio" id="review-star-1" name="rating" value="1" required /><label for="review-star-1" title="1">★</label>
        </fieldset>
        <textarea name="reviewComment" placeholder="${t('review_form_comment')}" rows="3" maxlength="1000" required></textarea>
        <button class="btn btn--primary btn--sm" type="submit">${t('review_form_submit')}</button>
        <p class="review-form__state" hidden></p>
      </form>
    </div>
  `;

  if (product.sale_mode === 'inquiry') {
    el.quickView.querySelector('[data-inquiry-form]')?.addEventListener('submit', (e) => handleProductInquirySubmit(e, product.id));
  }

  el.quickView.querySelector('[data-review-form]')?.addEventListener('submit', (e) => handleReviewSubmit(e, product.id));
  loadReviewsIntoQuickView(product.id);

  if (photos.length > 1) {
    const mainEl = el.quickView.querySelector('.quick-view__media-main');
    el.quickView.querySelectorAll('[data-gallery-thumb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.galleryThumb);
        mainEl.innerHTML = `<img src="${escapeHtml(photos[i])}" alt="${name}" decoding="async" />`;
        el.quickView.querySelectorAll('.quick-view__thumb').forEach((t) => t.classList.remove('quick-view__thumb--active'));
        btn.classList.add('quick-view__thumb--active');
      });
    });
  }
}

function reviewItemHTML(review) {
  const name = escapeHtml(review.reviewer_name);
  const comment = escapeHtml(review.comment);
  const stars = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
  const date = new Date(review.created_at).toLocaleDateString(getLang() === 'ti' ? 'ti' : 'en');
  return `
    <article class="review-item">
      <div class="review-item__head">
        <span class="review-item__stars" aria-label="${review.rating}/5">${stars}</span>
        <span class="review-item__name">${name}</span>
        <span class="review-item__date">${date}</span>
      </div>
      <p class="review-item__comment">${comment}</p>
    </article>
  `;
}

// Fetched separately from the product list (which only carries the
// avg/count summary) since a product's full review text is only ever
// needed once someone actually opens its quick view.
async function loadReviewsIntoQuickView(productId) {
  const listEl = el.quickView.querySelector('[data-reviews-list]');
  if (!listEl) return;
  try {
    const res = await fetch(`${API_BASE}/products/${productId}/reviews`);
    if (!res.ok) throw new Error('Request failed');
    const { reviews } = await res.json();
    // The visitor may have closed this product's quick view (or opened
    // a different one) while the request was in flight.
    if (!el.quickView.querySelector(`[data-reviews-section="${productId}"]`)) return;
    listEl.innerHTML = reviews.length ? reviews.map(reviewItemHTML).join('') : `<p class="state-message">${t('reviews_empty')}</p>`;
  } catch {
    if (el.quickView.querySelector(`[data-reviews-section="${productId}"]`)) {
      listEl.innerHTML = `<p class="state-message">${t('reviews_error')}</p>`;
    }
  }
}

async function handleReviewSubmit(e, productId) {
  e.preventDefault();
  const form = e.target;
  const stateEl = form.querySelector('.review-form__state');
  const submitBtn = form.querySelector('button[type="submit"]');
  const reviewerName = form.reviewerName.value.trim();
  const comment = form.reviewComment.value.trim();
  const checkedStar = form.querySelector('input[name="rating"]:checked');
  const rating = checkedStar ? Number(checkedStar.value) : 0;

  if (!reviewerName || !comment || !rating) {
    stateEl.hidden = false;
    stateEl.textContent = t('review_form_incomplete');
    return;
  }

  submitBtn.disabled = true;
  try {
    const res = await fetch(`${API_BASE}/products/${productId}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewerName, rating, comment }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || t('review_form_error'));

    updateCachedProductStats(productId, { avgRating: body.avgRating, reviewCount: body.reviewCount });

    const listEl = el.quickView.querySelector('[data-reviews-list]');
    if (listEl) {
      if (listEl.querySelector('.state-message')) listEl.innerHTML = '';
      listEl.insertAdjacentHTML('afterbegin', reviewItemHTML(body.review));
    }
    const summaryEl = el.quickView.querySelector('[data-reviews-summary]');
    if (summaryEl) {
      summaryEl.innerHTML = ratingSummaryHTML({ avgRating: body.avgRating, reviewCount: body.reviewCount });
    }

    form.reset();
    stateEl.hidden = false;
    stateEl.textContent = t('review_form_sent');
  } catch (err) {
    stateEl.hidden = false;
    stateEl.textContent = err.message || t('review_form_error');
  } finally {
    submitBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------

// Set true by the onSellerSwitch handler in wireEvents() for the
// duration of one cart.add() call, so addToCart() below knows to skip
// the routine "Added to cart" toast — otherwise it immediately
// overwrites the more important "cart was cleared" warning, since
// both use the same single toast element.
let justSwitchedSeller = false;

async function handleProductInquirySubmit(e, productId) {
  e.preventDefault();
  const form = e.target;
  const stateEl = form.querySelector('.quick-view__inquiry-state');
  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/products/${productId}/inquiry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: form.inquiryName.value.trim(),
        contact: form.inquiryContact.value.trim(),
        message: form.inquiryMessage.value.trim(),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not send your message.');
    stateEl.hidden = false;
    stateEl.textContent = t('inquiry_form_sent');
    form.reset();
    form.querySelectorAll('input, textarea').forEach((el) => (el.hidden = true));
  } catch (err) {
    stateEl.hidden = false;
    stateEl.textContent = err.message || 'Could not send your message.';
    submitBtn.disabled = false;
  }
}

async function addToCart(id) {
  let product = getProductById(id);
  if (!product) {
    await fetchProducts();
    product = getProductById(id);
  }
  if (!product) return;
  justSwitchedSeller = false;
  // cart.js stores a plain snapshot it knows nothing about i18n for, so
  // the name baked into that snapshot — what the cart list, checkout
  // line items and this toast all show — has to already be the one in
  // the buyer's current language.
  cart.add({ ...product, name: localizedName(product) });
  if (!justSwitchedSeller) {
    showToast(`Added “${localizedName(product)}” to your cart`);
  }
}

function animateAddButton(btn) {
  const use = btn.querySelector('use');
  if (!use) return;
  const original = use.getAttribute('href');
  btn.classList.add('btn--added');
  use.setAttribute('href', '#icon-check');
  setTimeout(() => {
    btn.classList.remove('btn--added');
    use.setAttribute('href', original);
  }, 1100);
}

async function startCheckout() {
  if (cart.items.length === 0) return;
  el.checkoutBtn.disabled = true;
  el.checkoutState.textContent = 'Starting checkout…';
  el.checkoutState.hidden = false;
  if (el.mnakfaNotice) el.mnakfaNotice.hidden = true;

  const deliveryDateTimeValue = el.deliveryDateTime?.value;
  const deliveryNoteValue = el.deliveryNote?.value.trim();
  const deliveryAddressValue = el.deliveryAddress?.value.trim();
  const buyerEmailValue = el.buyerEmail?.value.trim();
  const buyerPhoneValue = el.buyerPhone?.value.trim();
  const sizeStandardValue = el.sizeStandard?.value;
  const sizeWaistValue = el.sizeWaist?.value;
  const sizeChestValue = el.sizeChest?.value;
  const sizeHipValue = el.sizeHip?.value;
  const sizeHeightValue = el.sizeHeight?.value;
  const sizeShoeValue = el.sizeShoe?.value.trim();

  // A seller can't ship an order with nowhere to send it — checked
  // here before even calling the backend (which re-checks it anyway,
  // since this client-side check can't be trusted alone) so the buyer
  // gets an immediate, specific message instead of a generic failure.
  if (!deliveryAddressValue) {
    el.checkoutState.textContent = 'Please enter a shipping address before checking out.';
    el.checkoutState.hidden = false;
    el.checkoutBtn.disabled = false;
    el.deliveryAddress?.focus();
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/checkout/create-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
        deliveryAddress: deliveryAddressValue,
        requestedDeliveryAt: deliveryDateTimeValue ? new Date(deliveryDateTimeValue).toISOString() : undefined,
        deliveryNote: deliveryNoteValue || undefined,
        customerEmail: buyerEmailValue || undefined,
        customerPhone: buyerPhoneValue || undefined,
        sizeStandard: sizeStandardValue || undefined,
        sizeWaistCm: sizeWaistValue || undefined,
        sizeChestCm: sizeChestValue || undefined,
        sizeHipCm: sizeHipValue || undefined,
        sizeHeightCm: sizeHeightValue || undefined,
        sizeShoe: sizeShoeValue || undefined,
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || 'Checkout request failed');
    }
    const body = await res.json();

    // Two possible outcomes: a Stripe seller redirects to hosted
    // checkout as before; an mNakfa-only seller has no Stripe page to
    // send the buyer to, so the order is created directly (status
    // 'pending') and the buyer pays the seller's mNakfa number
    // themselves — see checkout.js and the README's manual delivery
    // confirmation section for the rest of that flow.
    if (body.paymentMethod === 'mnakfa') {
      el.checkoutState.hidden = true;
      if (el.mnakfaNotice) {
        el.mnakfaNotice.hidden = false;
        el.mnakfaNotice.innerHTML = `
          <svg class="icon"><use href="#icon-shield"></use></svg>
          <div>
            <h3 lang="ti">ብmNakfa ክትከፍል ኣለካ</h3>
            <h3>Pay via mNakfa</h3>
            <p>Send payment to <strong>${escapeHtml(body.mnakfaHolderName || 'the seller')}</strong> at
              <strong>${escapeHtml(body.mnakfaNumber)}</strong>, then wait for the seller to confirm — you'll get an
              SMS/WhatsApp update once they do.</p>
          </div>
        `;
      }
      cart.clear();
      renderCart();
      return;
    }

    window.location.href = body.url;
  } catch (err) {
    console.error(err);
    el.checkoutState.textContent = err.message || 'Could not start checkout. Please try again in a moment.';
    el.checkoutBtn.disabled = false;
  }
}

function handleSearch(query) {
  if (!el.searchResults) return;
  if (!query.trim()) {
    el.searchResults.innerHTML = '';
    el.searchResults.hidden = true;
    return;
  }
  import('./catalog.js').then(({ searchProducts }) => {
    const results = searchProducts(query).slice(0, 6);
    el.searchResults.hidden = false;
    el.searchResults.innerHTML = results.length
      ? results
          .map(
            (p) => `
        <button class="search-result" data-quick-view="${p.id}">
          <span>${escapeHtml(p.name)}</span>
          <span class="search-result__price">${formatPrice(p.price_cents, p.currency)}</span>
        </button>
      `
          )
          .join('')
      : '<p class="state-message">No matches found.</p>';
  });
}

const NEWSLETTER_KEY = 'hibretfamily_newsletter_subscribers';

function subscribeToNewsletter(email) {
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem(NEWSLETTER_KEY) || '[]');
  } catch {
    list = [];
  }
  const alreadySubscribed = list.includes(email);
  if (!alreadySubscribed) {
    list.push(email);
    try {
      localStorage.setItem(NEWSLETTER_KEY, JSON.stringify(list));
    } catch {
      // ignore — subscription still "succeeds" for this session
    }
  }
  return { alreadySubscribed };
}

// ---------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------

function wireEvents({ cartDrawer, quickViewModal }) {
  cart.onSellerSwitch(({ previousSellerName, product }) => {
    justSwitchedSeller = true;
    showToast(
      `A cart can only hold one seller's items — cleared ${previousSellerName || 'the previous seller'}'s items and added “${product.name}” from ${product.sellerName || 'this seller'}.`
    );
  });

  document.body.addEventListener('click', (e) => {
    const retryGridBtn = e.target.closest('[data-retry-grid]');
    if (retryGridBtn) {
      renderGrid();
      return;
    }

    const addBtn = e.target.closest('[data-add-to-cart]');
    if (addBtn) {
      addToCart(addBtn.dataset.addToCart);
      if (addBtn.classList.contains('btn--icon')) animateAddButton(addBtn);
      return;
    }

    const quickViewBtn = e.target.closest('[data-quick-view]');
    if (quickViewBtn) {
      const product = getProductById(quickViewBtn.dataset.quickView);
      if (product) {
        renderQuickView(product);
        quickViewModal.open();
      }
      return;
    }

    const deptTile = e.target.closest('.dept-link[data-category][data-audience]');
    if (deptTile) {
      e.preventDefault();
      activeCategory = deptTile.dataset.category;
      activeAudience = deptTile.dataset.audience;
      syncPillState();
      renderGrid();
      document.getElementById('shop')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const filterBtn = e.target.closest('[data-filter-category]');
    if (filterBtn) {
      e.preventDefault();
      activeCategory = filterBtn.dataset.filterCategory;
      activeAudience = '';
      syncPillState();
      renderGrid();
      document.getElementById('shop')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const removeBtn = e.target.closest('[data-remove]');
    if (removeBtn) {
      cart.remove(removeBtn.dataset.remove);
      return;
    }

    const qtyBtn = e.target.closest('[data-qty]');
    if (qtyBtn) {
      const item = cart.items.find((i) => i.productId === qtyBtn.dataset.id);
      if (item) cart.updateQuantity(item.productId, item.quantity + Number(qtyBtn.dataset.qty));
    }
  });

  el.categoryPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-category]');
    if (!btn) return;
    activeCategory = btn.dataset.category;
    syncPillState();
    renderGrid();
  });

  el.audiencePills?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-audience]');
    if (!btn) return;
    activeAudience = btn.dataset.audience;
    syncPillState();
    renderGrid();
  });

  el.checkoutBtn?.addEventListener('click', startCheckout);
  cart.onChange(renderCart);

  el.searchForm?.addEventListener('submit', (e) => e.preventDefault());
  el.searchInput?.addEventListener('input', (e) => handleSearch(e.target.value));
  document.addEventListener('click', (e) => {
    if (el.searchResults && !e.target.closest('.search-box')) {
      el.searchResults.hidden = true;
    }
  });

  el.newsletterForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.querySelector('input[type="email"]');
    const email = input?.value.trim();
    if (!email) return;

    const { alreadySubscribed } = subscribeToNewsletter(email);
    const form = e.target;
    const successEl = document.getElementById('newsletter-success');
    form.hidden = true;
    if (successEl) {
      successEl.hidden = false;
      successEl.textContent = alreadySubscribed
        ? `${email} is already on the list — thanks for being a Hibretfamily regular!`
        : `You're in! We'll send new arrivals and offers to ${email}.`;
    }
    showToast(alreadySubscribed ? 'Already subscribed' : 'Subscribed to Hibretfamily updates');
  });

  document.addEventListener('languagechange', () => {
    renderCategoryTiles();
    renderAdBannerCategories();
    renderGrid();
    renderCart();
  });
}

function syncPillState() {
  el.categoryPills?.querySelectorAll('[data-category]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.category === activeCategory);
  });
  el.audiencePills?.querySelectorAll('[data-audience]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.audience === activeAudience);
  });
}

// ---------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------

function init() {
  if (el.yearEl) el.yearEl.textContent = String(new Date().getFullYear());

  if (el.deliveryDateTime) {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    el.deliveryDateTime.min = now.toISOString().slice(0, 16);
  }

  initLanguageToggle();

  renderCategoryTiles();
  renderAdBannerCategories();
  renderCart();
  renderGrid();

  initHeaderScroll();
  initMobileNav();
  initScrollReveal();
  initHeroSlider('hero-slider');
  initBackToTop();

  const cartDrawer = initDrawer({ toggleId: 'cart-toggle', drawerId: 'cart-drawer', closeId: 'cart-close' });
  const quickViewModal = initModal('quick-view-modal');

  wireEvents({ cartDrawer, quickViewModal });
}

document.addEventListener('DOMContentLoaded', init);
