-- Gift lines: an item given free (price 0) that should read as a gift — on the
-- POS, the order page, the invoice and the customer's order summary — instead of
-- being hidden in an order-level discount. Stock is still deducted as usual.
alter table public.order_items add column if not exists is_gift boolean not null default false;
