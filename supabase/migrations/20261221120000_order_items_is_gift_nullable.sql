-- Hotfix: a POS cart with a gift line next to regular lines failed to create the
-- order ("null value in column is_gift"). In a bulk insert, supabase-js sends a
-- key that only some rows have as NULL for the others, which NOT NULL rejected.
-- NULL now simply means "not a gift" (the POS also always sends a boolean).
alter table public.order_items alter column is_gift drop not null;
