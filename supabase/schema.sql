-- Hibretfamily — Supabase schema
-- Run in the Supabase SQL editor, or via `supabase db push`
--
-- Hibretfamily is a MULTI-VENDOR MARKETPLACE: independent sellers list
-- and price their own products; Hibretfamily never holds their money.
-- Every sale is a Stripe Connect "destination charge" — the buyer pays
-- once, Stripe splits it instantly between the seller's own connected
-- account (their payout) and Hibretfamily's account (its commission).
-- No wallet, no holding period, no manual payout run.

create extension if not exists "uuid-ossp";

-- ---------------------------------------------------------------------
-- Product category enum (apparel, shoes, electronics, books, cosmetics,
-- traditional_wear, handmade, jewelry). Values stay in English so
-- they're a stable join/filter key; the storefront renders them in
-- Tigrinya via the I18N table in public/js/config.js (cat_apparel,
-- cat_shoes, ...), so the Tigrinya label is never duplicated — and
-- never able to drift out of sync — across rows.
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'product_category') then
    create type product_category as enum (
      'apparel', 'shoes', 'electronics', 'books', 'cosmetics',
      'traditional_wear', 'handmade', 'jewelry'
    );
  end if;
end$$;

-- traditional_wear/handmade/jewelry were added after the original five —
-- `add value if not exists` is safe to run again on a database that
-- already has them (including a fresh install, where the `create type`
-- above just added them already).
alter type product_category add value if not exists 'traditional_wear';
alter type product_category add value if not exists 'handmade';
alter type product_category add value if not exists 'jewelry';

-- Who a product is aimed at. Only meaningful for apparel/shoes, but
-- kept on every row (default 'unisex') so the storefront's Women/Men/
-- Kids filter can query a single flat table.
do $$
begin
  if not exists (select 1 from pg_type where typname = 'product_audience') then
    create type product_audience as enum (
      'women', 'men', 'kids', 'unisex'
    );
  end if;
end$$;

-- freemium: new/small sellers, no subscription fee, standard commission.
-- subscription: larger merchants paying a recurring platform fee —
-- server/routes/subscriptions.js gives them a reduced commission rate
-- as the incentive (see PLATFORM_COMMISSION_PERCENT_PREMIUM in .env).
do $$
begin
  if not exists (select 1 from pg_type where typname = 'seller_tier') then
    create type seller_tier as enum ('freemium', 'subscription');
  end if;
end$$;

do $$
begin
  if not exists (select 1 from pg_type where typname = 'order_status') then
    create type order_status as enum ('pending', 'paid', 'refunded', 'disputed', 'cancelled');
  end if;
end$$;

-- ---------------------------------------------------------------------
-- sellers — one row per merchant. `stripe_account_id` is their Stripe
-- Connect Express account; `charges_enabled` flips to true via the
-- account.updated webhook once they finish Stripe's own onboarding
-- (identity, bank details) — Hibretfamily never collects or stores
-- that itself. `agreed_to_liability_terms` must be true before
-- server/routes/sellers.js will create the account at all: sellers,
-- not the platform, are liable for what they list (see the bilingual
-- disclaimer in public/index.html's "Sell on Hibretfamily" section).
-- ---------------------------------------------------------------------
create table if not exists public.sellers (
  id                        uuid primary key default uuid_generate_v4(),
  business_name             text not null,
  email                     text not null unique,
  tier                      seller_tier not null default 'freemium',
  stripe_account_id         text unique,
  charges_enabled           boolean not null default false,
  stripe_subscription_id    text unique,
  subscription_status       text,
  agreed_to_liability_terms boolean not null default false,
  -- 'individual': a private person selling, no business registration.
  -- 'business': has their own KVK/VAT registration — shown back to
  -- them so their own invoicing/tax situation is theirs to track, not
  -- something Hibretfamily infers from anything else they typed.
  seller_type                text not null default 'individual' check (seller_type in ('individual', 'business')),
  -- A second, separate acknowledgment from agreed_to_liability_terms
  -- above: that one is about never listing unauthorized items, this
  -- one is the marketplace-intermediary disclaimer (quality, shipping,
  -- returns are the seller's own responsibility, not Hibretfamily's).
  agreed_to_marketplace_terms boolean not null default false,
  -- The seller dashboard's only "login": there is no password auth in
  -- this project yet, so a seller manages their own products by going
  -- back to /dashboard.html?sellerId=<id>&token=<access_token> — the
  -- same link they're shown once at registration. Treat it exactly
  -- like a password: server/routes/seller-products.js requires it on
  -- every write, and it's never included in any publicly-readable
  -- query (see the RLS note below).
  access_token              uuid not null default uuid_generate_v4(),
  -- Manual, non-Stripe payout path: Stripe has no presence in Eritrea,
  -- so a seller who only has a domestic bank/mobile-money contact (e.g.
  -- Himbol's mNakfa mobile money service, run over EriTel) records it
  -- here instead. There is no automation on this path — a buyer sends
  -- payment to this number directly and the seller confirms receipt in
  -- their own dashboard (see routes/seller-products.js for the "you
  -- need at least one payout method before listing" gate that uses it).
  mnakfa_number             text,
  mnakfa_holder_name        text,
  -- Which of Eritrea's 6 zobas (regions) the seller is in — not an ID
  -- document, just enough location context to be useful for support/
  -- disputes without collecting anything sensitive (see the PATCH
  -- payment-info route for the fixed list this is validated against).
  mnakfa_zoba               text,
  -- A short, seller-written bio shown on the storefront (quick-view —
  -- see public/js/main.js) alongside their products: who they are, what
  -- they make, why — the kind of context a buyer can't get from a
  -- product photo alone. Optional, free text, seller's own words in
  -- whichever language they write it (Tigrinya or English); nothing
  -- here is validated beyond length (see the PATCH /story route).
  story                     text,
  created_at                timestamptz not null default now()
);

-- `story` was added after the original table — safe to run again on a
-- database that already has it (including a fresh install, where
-- `create table` above just added it already).
alter table public.sellers add column if not exists story text;
alter table public.sellers add column if not exists seller_type text not null default 'individual' check (seller_type in ('individual', 'business'));
alter table public.sellers add column if not exists agreed_to_marketplace_terms boolean not null default false;

create index if not exists idx_sellers_stripe_account on public.sellers (stripe_account_id);

-- ---------------------------------------------------------------------
-- products — now owned by a seller, with a real price and stock count
-- (this is a real marketplace, not a curated link list). Deactivating
-- a listing (is_active = false) hides it without losing order history
-- that references it.
-- ---------------------------------------------------------------------
create table if not exists public.products (
  id           uuid primary key default uuid_generate_v4(),
  seller_id    uuid not null references public.sellers(id) on delete cascade,
  name         text not null,
  -- Optional English name, shown instead of `name` to a buyer who has
  -- switched the storefront to English (see localizedName in
  -- public/js/main.js) — null just means "show `name` either way",
  -- same as every other optional field in this table.
  name_en      text,
  -- 'checkout': the normal path, buyer pays through Stripe/mNakfa right
  -- here (see checkout.js). 'inquiry': no online payment at all — the
  -- storefront shows a "Contact Seller" button instead of Add to Cart
  -- (see POST /api/products/:id/inquiry), for stock a seller can only
  -- confirm and arrange directly with a buyer (e.g. imported goods not
  -- yet in hand). Deliberately NOT a stock/availability flag: it's a
  -- payment-path choice a seller makes per listing, orthogonal to
  -- `stock`.
  sale_mode    text not null default 'checkout' check (sale_mode in ('checkout', 'inquiry')),
  category     product_category not null,
  audience     product_audience not null default 'unisex',
  price_cents  integer not null check (price_cents >= 0),
  currency     text not null default 'usd',
  stock        integer not null default 0 check (stock >= 0),
  image_url    text,
  -- The full, ordered set of photos for this listing — image_url above
  -- is kept in lockstep as image_urls[1] (first element) purely so
  -- older code that only ever reads image_url (the product-card grid
  -- thumbnail) keeps working untouched. The storefront's quick-view
  -- (public/js/main.js) reads this array to show a gallery when a
  -- seller has uploaded more than one photo; an empty array just means
  -- "no photos yet", same as image_url being null.
  image_urls   text[] not null default '{}',
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

-- `image_urls` was added after the original table — safe to run again
-- on a database that already has it (including a fresh install, where
-- `create table` above just added it already).
alter table public.products add column if not exists image_urls text[] not null default '{}';
alter table public.products add column if not exists name_en text;
alter table public.products add column if not exists sale_mode text not null default 'checkout' check (sale_mode in ('checkout', 'inquiry'));

create index if not exists idx_products_seller on public.products (seller_id);
create index if not exists idx_products_category on public.products (category);
create index if not exists idx_products_audience on public.products (audience);
create index if not exists idx_products_active on public.products (is_active);

-- ---------------------------------------------------------------------
-- orders — one row per checkout. Deliberately single-seller: a
-- Stripe destination charge has exactly one `transfer_data.destination`,
-- so a cart can only ever hold one seller's products at a time (see
-- public/js/cart.js) and checkout enforces the same server-side.
-- `commission_cents` is what Hibretfamily's platform account keeps;
-- `subtotal_cents - commission_cents` is what actually reaches the
-- seller's own Stripe balance — Hibretfamily's account never holds it.
-- ---------------------------------------------------------------------
create table if not exists public.orders (
  id                    uuid primary key default uuid_generate_v4(),
  seller_id             uuid not null references public.sellers(id) on delete restrict,
  buyer_email           text,
  -- Collected via Stripe Checkout's own phone-number field (enabled in
  -- checkout.js), not typed on our own page — so it's whatever the
  -- buyer entered there. Used only to send the order-confirmation
  -- SMS/WhatsApp message (see server/lib/notify.js); null if the buyer
  -- left Stripe's phone field blank or Twilio isn't configured at all.
  buyer_phone           text,
  status                order_status not null default 'pending',
  subtotal_cents        integer not null default 0,
  commission_cents      integer not null default 0,
  currency              text not null default 'usd',
  -- A buyer's preferred delivery date/time, picked at checkout — a
  -- request the seller coordinates around, not a guaranteed slot (there
  -- is no delivery-logistics system in this project; sellers arrange
  -- delivery themselves, e.g. via Eritrea Post). Both optional: nothing
  -- here blocks a checkout that leaves them blank.
  requested_delivery_at timestamptz,
  delivery_note         text,
  -- Where the seller actually ships the order to. Unlike the two
  -- fields above, this one is REQUIRED at checkout (see checkout.js) —
  -- a seller with no address has nothing to pack a courier label
  -- around. Free text rather than structured street/city/postal
  -- fields, since a rigid Western-style address form doesn't fit every
  -- place an order might ship from or to.
  delivery_address      text,
  -- Clothing size, for tailored/made-to-order items (traditional wear
  -- in particular, per the business's own sellers) where there's no
  -- fixed off-the-rack stock to just pick a listed size from — a
  -- buyer gives either a standard label (size_standard) or their own
  -- body measurements, whichever they know, and the seller works from
  -- those directly. All optional and all nullable: most products
  -- (books, electronics...) need none of this, and even a clothing
  -- buyer might only know one or the other.
  size_standard         text,
  size_waist_cm         integer,
  size_chest_cm         integer,
  size_hip_cm           integer,
  size_height_cm        integer,
  -- A ready-made shoe size (e.g. "42" EU, "9.5" US) — a different kind
  -- of sizing from the made-to-order measurements above (shoes aren't
  -- tailored to a body measurement), so kept as its own free-text
  -- field rather than forced into the cm columns.
  size_shoe             text,
  -- Delivery confirmation, for the mNakfa/manual-shipping path where
  -- there's no Stripe webhook to mark anything automatically: the
  -- seller (or their in-Eritrea contact) sets shipped_at from their own
  -- dashboard, which texts the buyer a link carrying
  -- delivery_confirmation_token; the buyer confirming sets received_at.
  -- That token — not a login — is the "authorization" for the public
  -- confirm-receipt endpoint, the same unguessable-UUID model the
  -- receipt route already uses (see routes/orders.js).
  shipped_at             timestamptz,
  received_at            timestamptz,
  delivery_confirmation_token uuid not null default uuid_generate_v4(),
  stripe_checkout_session_id text unique,
  stripe_payment_intent_id   text,
  created_at            timestamptz not null default now()
);

create index if not exists idx_orders_seller on public.orders (seller_id);
create index if not exists idx_orders_stripe_session on public.orders (stripe_checkout_session_id);
create index if not exists idx_orders_stripe_intent on public.orders (stripe_payment_intent_id);

-- shipped_at/received_at/delivery_confirmation_token/delivery_address/
-- the size_* columns were all added after the original orders table —
-- safe to run again on a database that already has them (including a
-- fresh install, where `create table` above just added them already).
alter table public.orders add column if not exists shipped_at timestamptz;
alter table public.orders add column if not exists received_at timestamptz;
alter table public.orders add column if not exists delivery_confirmation_token uuid not null default uuid_generate_v4();
alter table public.orders add column if not exists delivery_address text;
alter table public.orders add column if not exists size_standard text;
alter table public.orders add column if not exists size_waist_cm integer;
alter table public.orders add column if not exists size_chest_cm integer;
alter table public.orders add column if not exists size_hip_cm integer;
alter table public.orders add column if not exists size_height_cm integer;
alter table public.orders add column if not exists size_shoe text;

-- ---------------------------------------------------------------------
-- decrement_product_stock — called once per line item from
-- routes/webhooks.js when Stripe confirms a sale, so a product's stock
-- count actually goes down. Done as a single atomic UPDATE (not a
-- read-then-write from the app) so two sales landing at the same
-- instant can't both read the same starting stock and oversell it.
-- ---------------------------------------------------------------------
create or replace function public.decrement_product_stock(p_product_id uuid, p_quantity integer)
returns void
language sql
as $$
  update public.products
  set stock = greatest(stock - p_quantity, 0)
  where id = p_product_id;
$$;

-- ---------------------------------------------------------------------
-- order_items — line items, price snapshotted at purchase time so a
-- later price edit on the product never rewrites order history.
-- ---------------------------------------------------------------------
create table if not exists public.order_items (
  id               uuid primary key default uuid_generate_v4(),
  order_id         uuid not null references public.orders(id) on delete cascade,
  product_id       uuid references public.products(id) on delete set null,
  quantity         integer not null check (quantity > 0),
  unit_price_cents integer not null check (unit_price_cents >= 0)
);

create index if not exists idx_order_items_order on public.order_items (order_id);

-- ---------------------------------------------------------------------
-- reviews — a buyer-submitted star rating and comment on a product.
-- Anyone can submit one directly from the storefront (no "verified
-- purchase" check yet — honest word-of-mouth feedback, not a
-- purchase-gated system), so validation here is intentionally basic: a
-- non-empty name and comment, and a rating from 1 to 5 (see the
-- matching checks in server/routes/products.js). Average rating and
-- review count are computed on read, not stored, so they're never out
-- of sync with the rows here.
-- ---------------------------------------------------------------------
create table if not exists public.reviews (
  id            uuid primary key default uuid_generate_v4(),
  product_id    uuid not null references public.products(id) on delete cascade,
  reviewer_name text not null,
  rating        smallint not null check (rating >= 1 and rating <= 5),
  comment       text not null,
  created_at    timestamptz not null default now()
);

create index if not exists idx_reviews_product on public.reviews (product_id, created_at desc);

-- ---------------------------------------------------------------------
-- lesson_interest — a pre-launch signup, not a real class yet: before
-- building out online lessons (English, Tigrinya, culture) with paid
-- booking, we're first finding out whether enough people actually want
-- them. A name and a way to reach back is all this needs to hold.
-- ---------------------------------------------------------------------
create table if not exists public.lesson_interest (
  id         uuid primary key default uuid_generate_v4(),
  name       text not null,
  contact    text not null,
  course     text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.sellers         enable row level security;
alter table public.products        enable row level security;
alter table public.orders          enable row level security;
alter table public.order_items     enable row level security;
alter table public.lesson_interest enable row level security;
alter table public.reviews         enable row level security;

-- Reviews: publicly readable (shown on every product), same as
-- products above — writes still only happen via the service-role key
-- from server/routes/products.js, which validates and inserts them.
drop policy if exists "reviews are publicly readable" on public.reviews;
create policy "reviews are publicly readable"
  on public.reviews for select
  using (true);

-- Products: publicly readable when active (storefront catalog).
-- Writes only via the service-role key from the backend.
drop policy if exists "active products are publicly readable" on public.products;
create policy "active products are publicly readable"
  on public.products for select
  using (is_active = true);

-- Sellers, orders and order_items hold commission-sensitive and
-- Stripe-account data and are never read by the storefront directly —
-- intentionally NO select policy on any of them. The backend's product
-- listing joins in just `sellers.business_name` server-side (using the
-- service-role key, which bypasses RLS) rather than exposing the
-- sellers table itself. RLS with zero policies denies all anon access.

-- Note: all writes to sellers/products/orders/order_items happen from
-- server.js using SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS. Never
-- expose that key to the frontend.

-- ---------------------------------------------------------------------
-- Data API grants — Supabase stopped auto-granting these to new public
-- tables from 2026-10-30 onward (existing tables, including all of
-- ours as of that date, keep what they already had and need nothing
-- here — this section only matters for a table created AFTER that
-- date, e.g. a fresh project, a preview branch, or a local
-- `supabase db reset`). Without an explicit grant, PostgREST (what
-- supabase-js talks to) refuses the table outright with "permission
-- denied", before RLS is even evaluated — RLS decides which ROWS a
-- grantee can see, this decides whether that role can reach the table
-- at all.
--
-- server.js is the only thing that ever queries these tables (see
-- config/supabase.js) and always does it as service_role, so that's
-- the only role that needs write access. `anon` gets read-only access
-- to products, matching the "publicly readable when active" RLS policy
-- above — harmless to grant even though nothing in this project
-- currently queries Supabase directly as anon (the frontend only talks
-- to our own API), and it keeps the grant truthful to the policy's own
-- documented intent.
grant select, insert, update, delete on public.sellers        to service_role;
grant select, insert, update, delete on public.products        to service_role;
grant select, insert, update, delete on public.orders           to service_role;
grant select, insert, update, delete on public.order_items      to service_role;
grant select, insert, update, delete on public.lesson_interest  to service_role;
grant select, insert, update, delete on public.reviews          to service_role;

grant select on public.products to anon;
grant select on public.reviews to anon;
