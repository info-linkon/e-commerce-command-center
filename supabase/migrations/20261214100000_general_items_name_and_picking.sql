-- General ("פריט כללי") order lines: a name, and a place in the picking list.
--
-- POS general items had only a price: every one was stored as a nameless line
-- (variation_id null) and skipped by picking, so they were easy to forget when
-- packing. Now the line keeps what the item is (custom_name) and gets picking
-- rows like any product (variation_id null, one row per unit). They still don't
-- touch stock.

alter table public.order_items add column if not exists custom_name text;

-- Auto-assignment (single warehouse): also create picking rows for general
-- lines, and assign orders that contain only general lines.
create or replace function public.auto_assign_order_to_single_warehouse(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wh uuid;
  v_count int;
  v_order record;
  v_item record;
  v_bundle record;
  v_bv uuid;
  v_comp record;
  v_row record;
  v_new_qty int;
begin
  select count(*), min(id::text)::uuid into v_count, v_wh
  from warehouses where is_active;
  if v_count <> 1 then
    return false;
  end if;

  -- Claim the order (row lock + still unassigned), like the client's claim.
  select id, order_number, status, source into v_order
  from orders
  where id = p_order_id
    and assigned_warehouse_id is null
    and deleted_at is null
    and source in ('website', 'pos')
    and status not in ('pending_payment', 'cancelled')
  for update;
  if not found then
    return false;
  end if;

  if not exists (select 1 from order_items where order_id = p_order_id) then
    return false;
  end if;

  create temp table if not exists _auto_assign_rows (variation_id uuid, qty int, order_item_id uuid) on commit drop;
  delete from _auto_assign_rows;

  for v_item in
    select oi.id, oi.variation_id, oi.quantity, oi.bundle_variation_id, pv.product_id
    from order_items oi
    left join product_variations pv on pv.id = oi.variation_id
    where oi.order_id = p_order_id and oi.variation_id is not null
  loop
    select id, bundle_type into v_bundle from bundles where product_id = v_item.product_id limit 1;
    if not found then
      insert into _auto_assign_rows values (v_item.variation_id, greatest(1, coalesce(v_item.quantity, 1)), v_item.id);
      continue;
    end if;

    if v_bundle.bundle_type::text = 'variable_bundle' then
      v_bv := v_item.bundle_variation_id;
      if v_bv is null then
        select id into v_bv from bundle_variations where bundle_id = v_bundle.id limit 1;
      end if;
      for v_comp in select variation_id, coalesce(quantity, 1) as quantity from bundle_variation_items where bundle_variation_id = v_bv loop
        insert into _auto_assign_rows values (v_comp.variation_id, v_comp.quantity * coalesce(v_item.quantity, 1), v_item.id);
      end loop;
    else
      for v_comp in select variation_id, coalesce(quantity, 1) as quantity from bundle_items where bundle_id = v_bundle.id loop
        insert into _auto_assign_rows values (v_comp.variation_id, v_comp.quantity * coalesce(v_item.quantity, 1), v_item.id);
      end loop;
    end if;
  end loop;

  -- Deduct stock (merged per variation) and log each change.
  for v_row in select variation_id, sum(qty)::int as qty from _auto_assign_rows where qty > 0 group by variation_id loop
    insert into inventory (variation_id, warehouse_id, quantity)
    values (v_row.variation_id, v_wh, -v_row.qty)
    on conflict (variation_id, warehouse_id)
    do update set quantity = coalesce(inventory.quantity, 0) - v_row.qty
    returning quantity into v_new_qty;

    insert into inventory_log (variation_id, warehouse_id, quantity_change, quantity_after, action_type, reference_id, notes)
    values (v_row.variation_id, v_wh, -v_row.qty, v_new_qty, 'sale', p_order_id,
            'שיוך אוטומטי של הזמנה #' || v_order.order_number || ' למחסן');
  end loop;

  update orders
  set assigned_warehouse_id = v_wh,
      status = case when status = 'pending' then 'processing' else status end,
      picking_status = 'not_started'
  where id = p_order_id;

  -- One picking row per physical unit (never twice for the same order).
  if not exists (select 1 from order_picking_items where order_id = p_order_id) then
    insert into order_picking_items (order_id, order_item_id, variation_id, quantity)
    select p_order_id, r.order_item_id, r.variation_id, 1
    from _auto_assign_rows r
    cross join lateral generate_series(1, r.qty)
    where r.qty > 0;

    -- General (custom) lines: no stock, but one picking row per unit so they
    -- are not forgotten when packing.
    insert into order_picking_items (order_id, order_item_id, variation_id, quantity)
    select p_order_id, oi.id, null, 1
    from order_items oi
    cross join lateral generate_series(1, greatest(1, coalesce(oi.quantity, 1)))
    where oi.order_id = p_order_id and oi.variation_id is null;
  end if;

  return true;
end;
$$;


-- Orders not yet shipped (pending/processing) that already have a picking list but no rows for their general
-- lines: add them, and reopen picking if it was marked complete without them.
with missing as (
  select oi.id as order_item_id, oi.order_id, greatest(1, coalesce(oi.quantity, 1)) as units
  from order_items oi
  join orders o on o.id = oi.order_id
  where oi.variation_id is null
    and o.deleted_at is null
    and o.assigned_warehouse_id is not null
    and o.status in ('pending', 'processing')
    and exists (select 1 from order_picking_items p where p.order_id = o.id)
    and not exists (select 1 from order_picking_items p where p.order_item_id = oi.id)
), ins as (
  insert into order_picking_items (order_id, order_item_id, variation_id, quantity)
  select m.order_id, m.order_item_id, null, 1
  from missing m cross join lateral generate_series(1, m.units)
  returning order_id
)
update orders set picking_status = 'in_progress'
where id in (select distinct order_id from ins) and picking_status = 'completed';
