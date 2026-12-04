// public/js/ui.js
//
// Generic, DOM-only interaction helpers shared across the page:
// mobile nav, header scroll state, drawers/modals, a hero slider,
// toast notifications and scroll-reveal animation. None of this
// touches cart or catalog data directly — main.js wires those in.

// Escapes a value for safe interpolation into an innerHTML template
// literal. Template literals do NOT auto-escape like `textContent`
// does, so any seller- or buyer-typed text (product names, business
// names, delivery notes, emails, image URLs) rendered this way must
// be passed through this first — otherwise a value like
// `<img src=x onerror=...>` typed as a "product name" runs as script
// for every visitor, and a quote inside it can break out of an
// attribute (e.g. a crafted image_url escaping `src="..."`).
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

export function initHeaderScroll() {
  const header = document.querySelector('.site-header');
  if (!header) return;
  const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

export function initMobileNav() {
  const toggle = document.getElementById('nav-toggle');
  const menu = document.getElementById('mobile-nav');
  const closeBtn = document.getElementById('mobile-nav-close');
  if (!toggle || !menu) return;

  const open = () => {
    menu.classList.add('open');
    toggle.setAttribute('aria-expanded', 'true');
    document.body.classList.add('no-scroll');
  };
  const close = () => {
    menu.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('no-scroll');
  };

  toggle.addEventListener('click', open);
  closeBtn?.addEventListener('click', close);
  menu.querySelectorAll('a').forEach((a) => a.addEventListener('click', close));
  menu.addEventListener('click', (e) => {
    if (e.target === menu) close();
  });
}

export function initDrawer({ toggleId, drawerId, closeId }) {
  const toggle = document.getElementById(toggleId);
  const drawer = document.getElementById(drawerId);
  const closeBtn = document.getElementById(closeId);
  if (!drawer) return { open: () => {}, close: () => {} };

  const open = () => {
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
  };
  const close = () => {
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
  };

  toggle?.addEventListener('click', open);
  closeBtn?.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });

  return { open, close };
}

export function initModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return { open: () => {}, close: () => {} };

  const open = () => {
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
  };
  const close = () => {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
  };

  modal.querySelectorAll('[data-close-modal]').forEach((el) => el.addEventListener('click', close));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });

  return { open, close };
}

export function initScrollReveal() {
  const targets = document.querySelectorAll('[data-reveal]');
  if (!('IntersectionObserver' in window) || targets.length === 0) {
    targets.forEach((el) => el.classList.add('is-visible'));
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 }
  );
  targets.forEach((el) => observer.observe(el));
}

export function initHeroSlider(rootId, { interval = 6000 } = {}) {
  const root = document.getElementById(rootId);
  if (!root) return;
  const slides = Array.from(root.querySelectorAll('.hero-slide'));
  const dots = Array.from(root.querySelectorAll('.hero-dot'));
  if (slides.length <= 1) return;

  let index = 0;
  let timer;

  const show = (i) => {
    slides[index].classList.remove('active');
    dots[index]?.classList.remove('active');
    index = (i + slides.length) % slides.length;
    slides[index].classList.add('active');
    dots[index]?.classList.add('active');
  };

  const next = () => show(index + 1);
  const restart = () => {
    clearInterval(timer);
    timer = setInterval(next, interval);
  };

  dots.forEach((dot, i) =>
    dot.addEventListener('click', () => {
      show(i);
      restart();
    })
  );

  restart();
}

let toastTimer;
export function showToast(message) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

// Builds a human-readable size summary from an order's size_* fields —
// shared by success.js (buyer receipt) and dashboard.js (seller order
// list) so the two surfaces never drift apart on how this reads. Safe
// to interpolate directly: size_standard is validated server-side
// against a fixed enum and the measurements are all numbers, never
// buyer-typed free text.
export function formatSize(order) {
  const parts = [];
  if (order.sizeStandard) parts.push(order.sizeStandard);
  const measurements = [];
  if (order.sizeWaistCm) measurements.push(`Waist ${order.sizeWaistCm}cm`);
  if (order.sizeChestCm) measurements.push(`Chest ${order.sizeChestCm}cm`);
  if (order.sizeHipCm) measurements.push(`Hip ${order.sizeHipCm}cm`);
  if (order.sizeHeightCm) measurements.push(`Height ${order.sizeHeightCm}cm`);
  if (measurements.length) parts.push(measurements.join(', '));
  if (order.sizeShoe) parts.push(`Shoe size ${order.sizeShoe}`);
  return parts.join(' — ');
}

export function initBackToTop() {
  const btn = document.getElementById('back-to-top');
  if (!btn) return;
  const onScroll = () => btn.classList.toggle('visible', window.scrollY > 600);
  window.addEventListener('scroll', onScroll, { passive: true });
  btn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
}
