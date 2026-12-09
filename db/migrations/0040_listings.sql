-- What a marketplace sale was for, as the marketplace names it: the listing's
-- title and the seller's own code for it (a custom label or SKU). Used to
-- find the item that sold; never a buyer's details.
ALTER TABLE payments ADD COLUMN listing_title text CHECK (length(listing_title) <= 200);
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN listing_sku text CHECK (length(listing_sku) <= 80);
--> statement-breakpoint
CREATE INDEX payments_listing_sku ON payments (business_id, lower(listing_sku)) WHERE listing_sku IS NOT NULL;
--> statement-breakpoint
-- Several items can share a code (ten copies of the same book), so codes no
-- longer have to be unique; a sale takes the oldest item on hand with its code.
DROP INDEX items_sku;
--> statement-breakpoint
CREATE INDEX items_sku ON items (business_id, lower(sku)) WHERE sku IS NOT NULL AND voided_at IS NULL;
