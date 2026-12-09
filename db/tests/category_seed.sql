-- Category seed and onboarding tests. Run after rls_and_integrity.sql (it
-- reuses its helpers and fake users).
\set QUIET on
SET client_min_messages = notice;
\pset tuples_only on
\pset format unaligned

SET ROLE test_app_login;
DO $$ BEGIN PERFORM set_config('app.user_id', 'a1000000-0000-0000-0000-000000000000', false),
                    set_config('app.business_id', '', false); END $$;

\o /dev/null
SELECT set_config('test.new_b', app.create_business('Birch Bodywork (fake)', 'sole_proprietor', 'America/Chicago')::text, false);
\o
\o /dev/null
SELECT set_config('app.business_id', current_setting('test.new_b'), false);
\o

SELECT test.ok('onboarding makes the creator the owner',
  (SELECT role FROM memberships WHERE business_id = current_setting('test.new_b')::uuid) = 'owner');
SELECT test.ok('onboarding seeds 47 default categories',
  (SELECT count(*) FROM categories WHERE business_id = current_setting('test.new_b')::uuid) = 47);
SELECT test.ok('the three-argument form makes a wellness business',
  (SELECT business_type FROM business_profiles WHERE business_id = current_setting('test.new_b')::uuid) = 'wellness'
  AND EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.new_b')::uuid AND template_key = 'inc_massage'));
SELECT test.ok('every seeded tax line is flagged as a placeholder',
  NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.new_b')::uuid AND NOT tax_line_is_placeholder));
SELECT test.ok('sole proprietor P&L categories get a Schedule C placeholder line',
  NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.new_b')::uuid AND on_pnl AND tax_line_code IS NULL));
SELECT test.ok('non-P&L categories get no tax line',
  NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.new_b')::uuid AND NOT on_pnl AND tax_line_code IS NOT NULL));
SELECT test.ok('tips default to a liability, not income',
  (SELECT c.type FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.new_b')::uuid AND d.purpose = 'payment_line:tip') = 'liability');
SELECT test.ok('all 10 line-kind defaults are set',
  (SELECT count(*) FROM category_defaults WHERE business_id = current_setting('test.new_b')::uuid) = 10);
SELECT test.ok('re-seeding adds nothing', app.seed_default_categories(current_setting('test.new_b')::uuid) = 0);

UPDATE categories SET tax_line_code = 'sched_c:27a', tax_line_label = 'Schedule C line 27a: Other expenses'
 WHERE business_id = current_setting('test.new_b')::uuid AND template_key = 'exp_supplies';
SELECT test.ok('editing a mapping clears its placeholder flag',
  (SELECT NOT tax_line_is_placeholder FROM categories
    WHERE business_id = current_setting('test.new_b')::uuid AND template_key = 'exp_supplies'));

\o /dev/null
SELECT set_config('test.s_corp', app.create_business('Aspen Spa Inc (fake)', 's_corp', 'America/Denver')::text, false);
\o
\o /dev/null
SELECT set_config('app.business_id', current_setting('test.s_corp'), false);
\o
SELECT test.ok('other entity types get categories but no tax lines, for the preparer to fill',
  (SELECT count(*) FILTER (WHERE tax_line_code IS NOT NULL) = 0 AND count(*) = 47
     FROM categories WHERE business_id = current_setting('test.s_corp')::uuid));

-- Each business type gets its own list, worded for it, with every default set.
DO $$ BEGIN PERFORM set_config('app.user_id', 'a1000000-0000-0000-0000-000000000000', false); END $$;
\o /dev/null
SELECT set_config('test.salon', app.create_business('Juniper Hair Studio (fake)', 'sole_proprietor', 'America/Chicago', 'hair')::text, false);
SELECT set_config('app.business_id', current_setting('test.salon'), false);
\o
SELECT test.ok('a hair salon gets hair services and no massage',
  EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.salon')::uuid AND name = 'Color and chemical services')
  AND NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.salon')::uuid AND template_key IN ('inc_massage', 'inc_wellness')));
SELECT test.ok('a hair salon''s services default to haircuts and styling',
  (SELECT c.template_key FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.salon')::uuid AND d.purpose = 'payment_line:service') = 'inc_hair');
SELECT test.ok('a hair salon can record booth or chair rent it pays',
  (SELECT name || '|' || type || '|' || tax_line_code FROM categories
    WHERE business_id = current_setting('test.salon')::uuid AND template_key = 'exp_booth_rent') = 'Booth or chair rent paid|expense|sched_c:20b');
SELECT test.ok('a hair salon''s tips are owed to stylists',
  (SELECT name FROM categories WHERE business_id = current_setting('test.salon')::uuid AND template_key = 'liab_tips') = 'Tips owed to stylists');

DO $$
DECLARE t business_type; b uuid;
BEGIN
  FOREACH t IN ARRAY enum_range(NULL::business_type) LOOP
    b := app.create_business('Type check ' || t || ' (fake)', 'single_member_llc', 'America/Chicago', t);
    PERFORM set_config('app.business_id', b::text, false);
    -- Appointment businesses have 10 defaults; an app business drops tips,
    -- gift cards, packages and room rent and adds digital sales, store tax and
    -- store and reseller fees, for 13. A marketplace seller drops the same four
    -- and adds store tax (line and fee), shipping, royalties, marketplace fees
    -- and shipping labels, for 12.
    IF (SELECT count(*) FROM category_defaults WHERE business_id = b)
       <> (CASE t::text WHEN 'software' THEN 13 WHEN 'marketplace' THEN 12 ELSE 10 END) THEN
      RAISE EXCEPTION 'business type % is missing a default category', t;
    END IF;
    IF (SELECT count(DISTINCT name) FROM categories WHERE business_id = b) <> (SELECT count(*) FROM categories WHERE business_id = b) THEN
      RAISE EXCEPTION 'business type % has two categories with the same name', t;
    END IF;
    IF EXISTS (SELECT 1 FROM categories WHERE business_id = b AND on_pnl AND tax_line_code IS NULL) THEN
      RAISE EXCEPTION 'business type % has a P&L category without a placeholder line', t;
    END IF;
  END LOOP;
  PERFORM set_config('app.business_id', '', false);
END $$;
SELECT test.ok('every business type seeds a complete list with every default set', true);

-- A photographer: sessions and shoots, prints, and camera gear, with every
-- shared category kept (they sell packages and gift cards too).
DO $$ BEGIN PERFORM set_config('app.user_id', 'a1000000-0000-0000-0000-000000000000', false); END $$;
\o /dev/null
SELECT set_config('test.photo', app.create_business('Sample Photo Studio (fake)', 'sole_proprietor', 'America/Chicago', 'creative')::text, false);
SELECT set_config('app.business_id', current_setting('test.photo'), false);
\o
SELECT test.ok('a photographer''s services default to sessions and shoots',
  (SELECT c.name FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.photo')::uuid AND d.purpose = 'payment_line:service') = 'Sessions and shoots');
SELECT test.ok('a photographer sells prints and keeps packages and gift cards',
  (SELECT count(*) FROM categories WHERE business_id = current_setting('test.photo')::uuid
    AND name IN ('Prints, albums and products', 'Gift cards outstanding', 'Packages unredeemed', 'Cameras, lenses and equipment')) = 4
  AND NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.photo')::uuid AND template_key = 'inc_massage'));

-- One business, several kinds of work: a photographer who also sells apps
-- gets the app categories and defaults, and keeps her own names and defaults.
UPDATE business_profiles SET also_does = '{software}' WHERE business_id = current_setting('test.photo')::uuid;
\o /dev/null
SELECT app.seed_default_categories(current_setting('test.photo')::uuid);
\o
SELECT test.ok('another kind of work adds its categories and fills only missing defaults',
  EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.photo')::uuid AND name = 'App and software sales')
  AND (SELECT c.template_key FROM category_defaults d JOIN categories c ON c.id = d.category_id
        WHERE d.business_id = current_setting('test.photo')::uuid AND d.purpose = 'payment_line:service') = 'inc_shoots'
  AND (SELECT c.template_key FROM category_defaults d JOIN categories c ON c.id = d.category_id
        WHERE d.business_id = current_setting('test.photo')::uuid AND d.purpose = 'fee:store_commission') = 'exp_store_commission'
  AND (SELECT name FROM categories WHERE business_id = current_setting('test.photo')::uuid AND template_key = 'exp_contractors') = 'Second shooters, assistants and contract help');

-- An app business: digital sales, store commission and store tax, and none of
-- the front-desk categories.
DO $$ BEGIN PERFORM set_config('app.user_id', 'a1000000-0000-0000-0000-000000000000', false); END $$;
\o /dev/null
SELECT set_config('test.apps', app.create_business('Sample Apps LLC (fake)', 'single_member_llc', 'America/Chicago', 'software')::text, false);
SELECT set_config('app.business_id', current_setting('test.apps'), false);
\o
SELECT test.ok('an app business gets app sales, in-app purchases and subscriptions',
  (SELECT count(*) FROM categories WHERE business_id = current_setting('test.apps')::uuid
    AND template_key IN ('inc_digital_sales', 'inc_in_app', 'inc_subscriptions', 'inc_client_work')) = 4);
SELECT test.ok('an app business has no tips, gift cards, packages, room rent or linens',
  NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.apps')::uuid
    AND template_key IN ('liab_tips', 'liab_gift_cards', 'liab_packages', 'inc_room_rent', 'exp_booth_rent', 'exp_linens', 'exp_cleaning', 'inc_packages', 'inc_gift_redeemed')));
SELECT test.ok('store commission is a fee on the P&L',
  (SELECT c.type || '|' || c.on_pnl || '|' || c.tax_line_code FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.apps')::uuid AND d.purpose = 'fee:store_commission') = 'expense|true|sched_c:10');
SELECT test.ok('tax a store collected and the tax it kept land in the same liability, off the P&L',
  (SELECT count(DISTINCT d.category_id) = 1 AND bool_and(c.type = 'liability' AND NOT c.on_pnl)
     FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.apps')::uuid AND d.purpose IN ('payment_line:store_tax', 'fee:store_tax')));
SELECT test.ok('an app business''s services default to client work',
  (SELECT c.template_key FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.apps')::uuid AND d.purpose = 'payment_line:service') = 'inc_client_work');
SELECT test.ok('a wellness business has no default for subscriptions',
  NOT EXISTS (SELECT 1 FROM category_defaults WHERE business_id = current_setting('test.new_b')::uuid AND purpose = 'payment_line:subscription'));

-- A marketplace seller: items sold, shipping charged, royalties, marketplace
-- fees and labels, inventory kept off the P&L, and no front-desk categories.
DO $$ BEGIN PERFORM set_config('app.user_id', 'a1000000-0000-0000-0000-000000000000', false); END $$;
\o /dev/null
SELECT set_config('test.shop', app.create_business('Sample Closet Resale (fake)', 'sole_proprietor', 'America/Chicago', 'marketplace')::text, false);
SELECT set_config('app.business_id', current_setting('test.shop'), false);
\o
SELECT test.ok('a marketplace seller''s items, shipping and royalties are income on line 1',
  (SELECT string_agg(c.name || ':' || c.tax_line_code, ',' ORDER BY d.purpose) FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.shop')::uuid AND d.purpose IN ('payment_line:product', 'payment_line:shipping', 'payment_line:royalty'))
  = 'Items sold:sched_c:1,Royalties:sched_c:1,Shipping charged to buyers:sched_c:1');
SELECT test.ok('marketplace fees are commissions and labels are an expense',
  (SELECT string_agg(c.template_key || ':' || c.tax_line_code, ',' ORDER BY d.purpose) FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.shop')::uuid AND d.purpose IN ('fee:marketplace', 'fee:shipping_label'))
  = 'exp_marketplace_fees:sched_c:10,exp_shipping:sched_c:27a');
SELECT test.ok('sales tax a marketplace collected stays off the P&L',
  (SELECT count(DISTINCT d.category_id) = 1 AND bool_and(c.type = 'liability' AND NOT c.on_pnl AND c.name = 'Sales tax collected by marketplaces')
     FROM category_defaults d JOIN categories c ON c.id = d.category_id
    WHERE d.business_id = current_setting('test.shop')::uuid AND d.purpose IN ('payment_line:store_tax', 'fee:store_tax')));
SELECT test.ok('inventory purchases are an asset and cost of items sold is line 4',
  (SELECT type || '|' || on_pnl FROM categories WHERE business_id = current_setting('test.shop')::uuid AND template_key = 'asset_inventory') = 'asset|false'
  AND (SELECT name || '|' || tax_line_code FROM categories WHERE business_id = current_setting('test.shop')::uuid AND template_key = 'cogs_retail') = 'Cost of items sold|sched_c:4');
SELECT test.ok('a marketplace seller has no tips, gift cards, packages, room rent or linens',
  NOT EXISTS (SELECT 1 FROM categories WHERE business_id = current_setting('test.shop')::uuid
    AND template_key IN ('liab_tips', 'liab_gift_cards', 'liab_packages', 'inc_room_rent', 'exp_booth_rent', 'exp_linens', 'exp_cleaning', 'inc_packages', 'inc_gift_redeemed')));

-- An app business that also sells books as royalties adds the marketplace
-- categories and keeps its own names.
\o /dev/null
SELECT set_config('app.business_id', current_setting('test.apps'), false);
\o
UPDATE business_profiles SET also_does = '{marketplace}' WHERE business_id = current_setting('test.apps')::uuid;
\o /dev/null
SELECT app.seed_default_categories(current_setting('test.apps')::uuid);
\o
SELECT test.ok('an app business that also sells on marketplaces gets royalties and keeps its own names',
  EXISTS (SELECT 1 FROM category_defaults d JOIN categories c ON c.id = d.category_id
           WHERE d.business_id = current_setting('test.apps')::uuid AND d.purpose = 'payment_line:royalty' AND c.name = 'Royalties')
  AND (SELECT name FROM categories WHERE business_id = current_setting('test.apps')::uuid AND template_key = 'inc_retail') = 'Physical products and merch');

-- Staff of Willow cannot seed it.
DO $$ BEGIN PERFORM set_config('app.user_id', 'a2000000-0000-0000-0000-000000000000', false),
                    set_config('app.business_id', 'a0000000-0000-0000-0000-000000000000', false); END $$;
SELECT test.fails('staff cannot seed categories', $$ SELECT app.seed_default_categories('a0000000-0000-0000-0000-000000000000') $$);
DO $$ BEGIN PERFORM set_config('app.user_id', '', false); END $$;
SELECT test.fails('creating a business requires sign-in', $$ SELECT app.create_business('X', 'other', 'UTC') $$);
SELECT test.fails('creating a business with a bad time zone', $$
  SELECT set_config('app.user_id', 'a1000000-0000-0000-0000-000000000000', true);
  SELECT app.create_business('X', 'other', 'Mars/Olympus') $$);

RESET ROLE;
\echo 'All category seed tests passed.'
