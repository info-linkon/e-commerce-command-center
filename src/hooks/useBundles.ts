import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { TablesInsert } from "@/integrations/supabase/types";
import { toast } from "sonner";
import { syncProductToWoo } from "@/lib/wooProductSync";
import { copyName, copySku, copySlug } from "@/lib/copy-names";

export function useBundles() {
  return useQuery({
    queryKey: ["bundles"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bundles")
        .select("*, products(name, name_ar, image_url, sale_price, cost_price, shipping_price, category_id, sku, slug, product_number, is_published, is_featured, categories!products_category_id_fkey(name)), bundle_items(*, product_variations(name, sku))")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useBundle(id: string | undefined) {
  return useQuery({
    queryKey: ["bundles", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bundles")
        .select("*, products(name, name_ar, image_url, sale_price, compare_at_price, cost_price, shipping_price, category_id, sku, slug, product_number, description, description_ar, short_description, short_description_ar, is_published, product_type, gallery_images, meta_title, meta_title_he, meta_description, meta_description_he, categories!products_category_id_fkey(name)), bundle_items(*, product_variations(name, sku, price))")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data;
    },
  });
}

export function useCreateBundle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      productData,
      bundleType,
      items,
    }: {
      productData: TablesInsert<"products">;
      bundleType: "simple_bundle" | "variable_bundle";
      items: { variation_id: string; quantity: number }[];
    }) => {
      const { data: product, error: pErr } = await supabase
        .from("products")
        .insert(productData)
        .select()
        .single();
      if (pErr) throw pErr;

      const { data: bundle, error: bErr } = await supabase
        .from("bundles")
        .insert({ product_id: product.id, bundle_type: bundleType })
        .select()
        .single();
      if (bErr) throw bErr;

      if (items.length > 0) {
        const { error: iErr } = await supabase
          .from("bundle_items")
          .insert(items.map((item) => ({ ...item, bundle_id: bundle.id })));
        if (iErr) throw iErr;
      }

      return bundle;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bundles"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      toast.success("המארז נוצר בהצלחה");
    },
    onError: () => toast.error("שגיאה ביצירת מארז"),
  });
}

export function useUpdateBundle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      bundleId,
      productId,
      productData,
      bundleType,
      items,
    }: {
      bundleId: string;
      productId: string;
      productData: Partial<TablesInsert<"products">>;
      bundleType: "simple_bundle" | "variable_bundle";
      items: { variation_id: string; quantity: number }[];
    }) => {
      // Update product
      const { error: pErr } = await supabase
        .from("products")
        .update(productData)
        .eq("id", productId);
      if (pErr) throw pErr;

      // Update bundle type
      const { error: bErr } = await supabase
        .from("bundles")
        .update({ bundle_type: bundleType })
        .eq("id", bundleId);
      if (bErr) throw bErr;

      // Replace bundle items
      await supabase.from("bundle_items").delete().eq("bundle_id", bundleId);
      if (items.length > 0) {
        const { error: iErr } = await supabase
          .from("bundle_items")
          .insert(items.map((item) => ({ ...item, bundle_id: bundleId })));
        if (iErr) throw iErr;
      }

      // Sync bundle product (price/description/status) to WooCommerce so
      // the public site reflects the update. Fire-and-forget — Woo failures
      // shouldn't block the CRM save.
      syncProductToWoo(productId);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bundles"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      toast.success("המארז עודכן בהצלחה");
    },
    onError: (err: any) => {
      console.error("Update bundle error:", err, JSON.stringify(err));
      toast.error(`שגיאה בעדכון מארז: ${err?.message || "unknown"}`);
    },
  });
}

export function useDuplicateBundle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ bundleId, productId }: { bundleId: string; productId: string }) => {
      const seed = Math.random().toString(36).slice(2, 6);
      const [{ data: srcProduct, error: pErr }, { data: srcBundle, error: bErr }] = await Promise.all([
        supabase.from("products").select("*").eq("id", productId).single(),
        supabase.from("bundles").select("*").eq("id", bundleId).single(),
      ]);
      if (pErr) throw pErr;
      if (bErr) throw bErr;

      // The copy starts as a hidden draft with its own slug / SKU (slug is unique,
      // which is what made every duplicate fail before).
      const { id: _id, product_number: _n, created_at: _c, updated_at: _u, woo_id: _w, ...productFields } = srcProduct as any;
      const { data: newProduct, error: npErr } = await supabase
        .from("products")
        .insert({
          ...productFields,
          name: copyName(productFields.name),
          name_ar: copyName(productFields.name_ar, "(نسخة)"),
          slug: copySlug(productFields.slug, seed),
          sku: copySku(productFields.sku, seed),
          woo_id: null,
          is_published: false,
        })
        .select()
        .single();
      if (npErr) throw npErr;

      try {
        // The bundle product's own variations (the sellable "ברירת מחדל" line).
        const { data: srcPVs, error: pvErr } = await supabase.from("product_variations").select("*").eq("product_id", productId);
        if (pvErr) throw pvErr;
        if (srcPVs && srcPVs.length > 0) {
          const { error } = await supabase.from("product_variations").insert(
            srcPVs.map(({ id: _i, created_at: _ca, updated_at: _ua, woo_id: _wi, product_id: _p, ...v }: any) => ({
              ...v, product_id: newProduct.id, sku: copySku(v.sku, seed), woo_id: null,
            })),
          );
          if (error) throw error;
        }

        const { id: _bid, product_id: _bp, created_at: _bc, ...bundleFields } = srcBundle as any;
        const { data: newBundle, error: nbErr } = await supabase
          .from("bundles")
          .insert({ ...bundleFields, product_id: newProduct.id })
          .select()
          .single();
        if (nbErr) throw nbErr;

        const { data: srcItems, error: siErr } = await supabase
          .from("bundle_items").select("variation_id, quantity").eq("bundle_id", bundleId);
        if (siErr) throw siErr;
        if (srcItems && srcItems.length > 0) {
          const { error } = await supabase.from("bundle_items").insert(srcItems.map((i) => ({ ...i, bundle_id: newBundle.id })));
          if (error) throw error;
        }

        const { data: srcVars, error: svErr } = await supabase
          .from("bundle_variations").select("*, bundle_variation_items(variation_id, quantity)").eq("bundle_id", bundleId);
        if (svErr) throw svErr;
        for (const sv of srcVars || []) {
          const { id: _vid, bundle_id: _vb, created_at: _vc, woo_id: _vw, bundle_variation_items, ...varFields } = sv as any;
          const { data: newVar, error: nvErr } = await supabase
            .from("bundle_variations")
            .insert({ ...varFields, bundle_id: newBundle.id, sku: copySku(varFields.sku, seed), woo_id: null })
            .select()
            .single();
          if (nvErr) throw nvErr;
          const varItems = bundle_variation_items || [];
          if (varItems.length > 0) {
            const { error } = await supabase.from("bundle_variation_items").insert(
              varItems.map((vi: any) => ({ variation_id: vi.variation_id, quantity: vi.quantity, bundle_variation_id: newVar.id })),
            );
            if (error) throw error;
          }
        }

        return newBundle;
      } catch (err) {
        // Don't leave a half-made copy behind.
        const { data: b } = await supabase.from("bundles").select("id").eq("product_id", newProduct.id).maybeSingle();
        if (b) {
          const { data: vs } = await supabase.from("bundle_variations").select("id").eq("bundle_id", b.id);
          const vIds = (vs || []).map((v) => v.id);
          if (vIds.length) {
            await supabase.from("bundle_variation_items").delete().in("bundle_variation_id", vIds);
            await supabase.from("bundle_variations").delete().in("id", vIds);
          }
          await supabase.from("bundle_items").delete().eq("bundle_id", b.id);
          await supabase.from("bundles").delete().eq("id", b.id);
        }
        await supabase.from("product_variations").delete().eq("product_id", newProduct.id);
        await supabase.from("products").delete().eq("id", newProduct.id);
        throw err;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bundles"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      toast.success("המארז שוכפל — העותק נשמר כטיוטה לא מפורסמת");
    },
    onError: (err: any) => {
      console.error("Duplicate bundle error:", err, JSON.stringify(err));
      toast.error(`שגיאה בשכפול מארז: ${err?.message || "unknown"}`);
    },
  });
}

export function useDeleteBundle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ bundleId, productId }: { bundleId: string; productId: string }) => {
      await supabase.from("bundle_items").delete().eq("bundle_id", bundleId);
      await supabase.from("bundles").delete().eq("id", bundleId);
      const { error } = await supabase.from("products").delete().eq("id", productId);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bundles"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      toast.success("המארז נמחק בהצלחה");
    },
    onError: () => toast.error("שגיאה במחיקת מארז"),
  });
}
