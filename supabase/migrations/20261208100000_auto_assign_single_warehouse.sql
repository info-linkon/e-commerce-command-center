-- Automatic warehouse assignment + stock deduction when the business runs a
-- single active warehouse.
--
-- Until now every order waited for staff to pick a warehouse on the order page
-- ("שייך והורד מלאי"), and only then was stock deducted. With one warehouse
-- there is nothing to choose, so orders are assigned and deducted on their own:
--   * cash / POS orders — as soon as their lines are saved (status 'pending');
--   * card / payment-link orders — when payment moves them out of
--     'pending_payment' (the HYP code is untouched; this reacts to its update).
-- With more than one active warehouse nothing happens and the manual flow stays.
--
-- Mirrors useAssignWarehouse (src/hooks/useOrders.ts): bundles are expanded to
-- their component variations, stock is deducted and logged as 'sale', the order
-- moves to 'processing' with picking 'not_started', and one picking row is
-- created per physical unit. Cancelling an assigned order already restores stock.
--
-- Never raises: a failure here must not block order creation or a payment
-- update, it only leaves the order for manual assignment as before.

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

  if not exists (select 1 from order_items where order_id = p_order_id and variation_id is not null) then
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
  end if;

  return true;
end;
$$;

revoke all on function public.auto_assign_order_to_single_warehouse(uuid) from public, anon;
grant execute on function public.auto_assign_order_to_single_warehouse(uuid) to authenticated, service_role;

-- Safe wrapper used by the triggers: never lets an error escape.
create or replace function public.try_auto_assign_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.auto_assign_order_to_single_warehouse(p_order_id);
exception when others then
  raise warning 'auto warehouse assignment failed for order %: %', p_order_id, sqlerrm;
end;
$$;

revoke all on function public.try_auto_assign_order(uuid) from public, anon, authenticated;

-- Cash / POS orders: right after their lines are inserted (one statement for
-- all lines in both web-create-order and useCreateOrder).
create or replace function public.trg_auto_assign_after_items()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
begin
  for v_order_id in
    select distinct n.order_id
    from new_items n
    join orders o on o.id = n.order_id
    where o.status = 'pending' and o.assigned_warehouse_id is null
  loop
    perform public.try_auto_assign_order(v_order_id);
  end loop;
  return null;
end;
$$;

drop trigger if exists trg_auto_assign_after_items on public.order_items;
create trigger trg_auto_assign_after_items
after insert on public.order_items
referencing new table as new_items
for each statement
execute function public.trg_auto_assign_after_items();

-- Card / payment-link orders: when payment moves them out of pending_payment.
create or replace function public.trg_auto_assign_after_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.try_auto_assign_order(new.id);
  return null;
end;
$$;

drop trigger if exists trg_auto_assign_after_payment on public.orders;
create trigger trg_auto_assign_after_payment
after update of status on public.orders
for each row
when (old.status = 'pending_payment' and new.status not in ('pending_payment', 'cancelled') and new.assigned_warehouse_id is null)
execute function public.trg_auto_assign_after_payment();
