import { useParams, useSearchParams } from "react-router-dom";
import { useWebProduct, useWebProductVariations, useWebBundleVariations } from "@/hooks/useWebProducts";
import { useCartStore } from "@/lib/web-cart-store";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import { ShoppingCart, Minus, Plus, Share2, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useBundleStock } from "@/hooks/useBundleStock";
import { fbq } from "@/lib/meta-pixel";
import { ttq } from "@/lib/tiktok-pixel";
import { gaViewItem, gaAddToCart } from "@/lib/gtag";
import { useLanguage } from "@/hooks/useLanguage";
import { RelatedProductsSection } from "@/components/web/RelatedProductsSection";
import { WebBreadcrumb } from "@/components/web/WebBreadcrumb";
import { effectivePrice } from "@/lib/pricing";
import { Seo } from "@/components/web/Seo";
import { imageSrcSet, resizedImage } from "@/lib/image";
import { useSiteSection } from "@/hooks/useSiteContent";

export default function WebProductPage() {
  const { lang, t } = useLanguage();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const preselectVariationId = searchParams.get("v");
  const { data: product, isLoading } = useWebProduct(id);
  const productId = product?.id;
  const { data: variations } = useWebProductVariations(productId);
  const addItem = useCartStore((s) => s.addItem);

  const [selectedVariation, setSelectedVariation] = useState<string | null>(null);

  // Preselect variation from URL (?v=...) once variations are loaded
  useEffect(() => {
    if (!preselectVariationId || !variations) return;
    const match = variations.find((v) => v.id === preselectVariationId);
    if (match) setSelectedVariation(match.id);
  }, [preselectVariationId, variations]);
  const [quantity, setQuantity] = useState(1);
  const [mainImage, setMainImage] = useState<string | null>(null);
  const { data: shippingSettingsRow } = useSiteSection("settings", "shipping_methods");
  const { data: paymentSettingsRow } = useSiteSection("settings", "payment_methods");

  // Check if product is a bundle
  const { data: bundleData } = useQuery({
    queryKey: ["product-bundle", productId],
    enabled: !!productId,
    queryFn: async () => {
      const { data } = await supabase
        .from("bundles")
        .select("id, bundle_type")
        .eq("product_id", productId!)
        .maybeSingle();
      return data;
    },
  });

  // Fetch bundle variations for variable bundles
  const { data: bundleVariations } = useWebBundleVariations(
    bundleData?.bundle_type === "variable_bundle" ? bundleData?.id : undefined
  );

  const { data: bundleStockResult } = useBundleStock(bundleData?.id, bundleData?.bundle_type);

  // Fetch inventory stock for regular (non-bundle) products
  const { data: inventoryStock } = useQuery({
    queryKey: ["product-inventory-stock", productId],
    enabled: !!productId && !bundleData,
    queryFn: async () => {
      // Get all variations for this product
      const { data: vars } = await supabase
        .from("product_variations")
        .select("id")
        .eq("product_id", productId!);
      if (!vars || vars.length === 0) return new Map<string, number>();
      const varIds = vars.map(v => v.id);
      const { data: inv } = await supabase
        .from("inventory")
        .select("variation_id, quantity")
        .in("variation_id", varIds);
      const stockMap = new Map<string, number>();
      for (const row of (inv || [])) {
        stockMap.set(row.variation_id, (stockMap.get(row.variation_id) || 0) + row.quantity);
      }
      return stockMap;
    },
  });

  // Meta Pixel: ViewContent — at the product page the visitor hasn't picked
  // a variation yet, so we send the parent SKU as a `product_group` (this
  // matches `g:item_group_id` in the Meta product feed).
  useEffect(() => {
    if (product && product.sku) {
      // Always report the price the customer actually pays — a null/0 value
      // makes Meta & TikTok flag the event as invalid.
      const viewValue = effectivePrice(product.sale_price, (product as any).compare_at_price).price;
      if (viewValue <= 0) return;
      fbq("ViewContent", {
        content_ids: [product.sku],
        content_name: product.name_ar || product.name,
        content_type: "product_group",
        value: viewValue,
        currency: "ILS",
      });
      // TikTok Pixel: ViewContent
      ttq("ViewContent", {
        contents: [{
          content_id: product.sku,
          content_type: "product_group",
          content_name: product.name_ar || product.name,
          price: viewValue,
          quantity: 1,
        }],
        value: viewValue,
        currency: "ILS",
      });
      // GA4: view_item
      gaViewItem(viewValue, [{
        item_id: product.sku,
        item_name: product.name_ar || product.name,
        price: viewValue,
        quantity: 1,
      }]);
    }
  }, [product?.id]);

  // Auto-select an in-stock variation if the current selection is out of stock
  useEffect(() => {
    if (!inventoryStock) return;
    if (!variations || variations.length === 0) return;
    if (!product || product.product_type !== "variable") return;
    const current = selectedVariation
      ? variations.find((v) => v.id === selectedVariation)
      : variations[0];
    if (!current) return;
    const currentStock = inventoryStock.get(current.id) || 0;
    if (currentStock > 0) return;
    const available = variations.find((v) => (inventoryStock.get(v.id) || 0) > 0);
    if (available && available.id !== current.id) {
      setSelectedVariation(available.id);
    }
  }, [inventoryStock, variations, product?.product_type]);

  if (isLoading) {
    return (
      <div className="container py-16 text-center text-muted-foreground">{t("جاري التحميل...", "טוען...")}</div>
    );
  }

  if (!product) {
    return (
      <div className="container py-16 text-center text-muted-foreground">{t("المنتج غير موجود", "המוצר לא נמצא")}</div>
    );
  }

  const gallery = Array.isArray(product.gallery_images)
    ? (product.gallery_images as { src: string }[])
    : [];
  const allImages = [
    ...(product.image_url ? [product.image_url] : []),
    ...gallery.map((g) => g.src),
  ];

  // Determine product display type.
  // Rule: if product is registered as a bundle, rely EXCLUSIVELY on bundle tables
  // (bundle_variations / bundle_items). Never fall back to product_variations for bundles.
  const isBundle = !!bundleData;
  const isVariableBundle = bundleData?.bundle_type === "variable_bundle" && bundleVariations && bundleVariations.length > 0;
  const isVariable = !isBundle && product.product_type === "variable" && variations && variations.length > 0;

  // Active variation for regular variable products
  const activeVariation = isVariable
    ? variations!.find((v) => v.id === selectedVariation) || variations![0]
    : null;

  // Active bundle variation for variable bundles
  const activeBundleVariation = isVariableBundle
    ? bundleVariations!.find((v) => v.id === selectedVariation) || bundleVariations![0]
    : null;

  // For variable bundles/products, the variation can override the bundle/product
  // level price. If the variation's field is empty (0 / null), fall back to the
  // parent product's value so admins can edit at either level.
  const activeVar = (activeBundleVariation || activeVariation) as any | null;
  const productCompare = (product as any).compare_at_price;
  // Auto-swap via the shared canonical rule (see src/lib/pricing.ts).
  const { price, comparePrice, discountPercent } = effectivePrice(
    activeVar?.price,
    activeVar?.compare_at_price,
    product.sale_price,
    productCompare,
  );

  // When a variation (product or bundle) has its own image, prefer it for the main
  // image slot unless the user already picked a specific thumbnail (`mainImage`).
  const variationImage: string | null =
    (activeBundleVariation as any)?.image_url ||
    (activeVariation as any)?.image_url ||
    null;
  const displayImage = mainImage || variationImage || allImages[0] || null;

  const displayName = lang === "he" ? (product.name || product.name_ar) : (product.name_ar || product.name);

  // Shipping + installments info shown next to the price (previously only
  // visible on the checkout page). Shipping is per-product, same as the cart.
  const shippingSettings = (shippingSettingsRow?.content || {}) as any;
  const paymentSettings = (paymentSettingsRow?.content || {}) as any;
  const deliveryEnabled = shippingSettings.delivery_enabled !== false;
  const pickupEnabled = shippingSettings.pickup_enabled !== false;
  const shippingPrice = Number((product as any).shipping_price || 0);
  const creditEnabled = paymentSettings.credit?.enabled !== false;
  // Matches Tash="3" hardcoded in hyp-create-payment.
  const maxInstallments = 3;

  // Bundle stock check
  const isBundleOutOfStock = (() => {
    if (!bundleData || !bundleStockResult) return false;
    if (bundleStockResult.simple) return !bundleStockResult.simple.inStock;
    // For variable bundles, check the selected variation
    if (isVariableBundle && bundleStockResult.variations && activeBundleVariation) {
      const varStock = bundleStockResult.variations.get(activeBundleVariation.id);
      return varStock ? !varStock.inStock : false;
    }
    return false;
  })();

  // Regular product stock check (only for non-bundles)
  const isRegularOutOfStock = (() => {
    if (isBundle) return false; // bundles handled by isBundleOutOfStock
    if (!inventoryStock) return false;
    if (isVariable && activeVariation) {
      // Variable product — out of stock only if ALL variations are <= 0
      if (!variations || variations.length === 0) return true;
      return variations.every((v) => (inventoryStock.get(v.id) || 0) <= 0);
    }
    // Simple product — prefer canonical "ברירת מחדל" variation (matches cart logic)
    if (variations && variations.length > 0) {
      const target = variations.find((v) => v.name === "ברירת מחדל") || variations[0];
      return (inventoryStock.get(target.id) || 0) <= 0;
    }
    return false;
  })();

  // Empty simple bundle (no bundle_items configured) → block ordering
  const isEmptySimpleBundle =
    bundleData?.bundle_type === "simple_bundle" &&
    bundleStockResult?.simple &&
    bundleStockResult.simple.maxQuantity === 0;

  const isOutOfStock = isBundleOutOfStock || isRegularOutOfStock || !!isEmptySimpleBundle;

  const handleAddToCart = () => {
    if (isVariable && !activeVariation) {
      toast.error(t("الرجاء اختيار نوع المنتج", "יש לבחור סוג מוצר"));
      return;
    }
    if (isVariableBundle && !activeBundleVariation) {
      toast.error(t("الرجاء اختيار نوع الطقم", "יש לבחור סוג ערכה"));
      return;
    }

    // Determine cart line ID — must come from the right source per product type:
    // - variable bundle → bundle_variation.id
    // - simple bundle  → the product's "ברירת מחדל" variation (NEVER any other
    //   product_variation, even if Woo imported some — those would create
    //   ghost order lines for variations the customer never picked).
    // - variable product → selected product_variation.id
    // - simple product → prefer "ברירת מחדל", else first variation (legacy)
    let variationId: string;
    let variationName = "";
    if (isVariableBundle && activeBundleVariation) {
      // Variable bundle — order line MUST point at a real product_variation
      // (the checkout normalizer + order_items.variation_id FK both expect
      // a product_variations.id, not a bundle_variations.id). Use the
      // canonical "ברירת מחדל" product_variation, and keep the chosen
      // bundle_variation_id alongside via `bundleVariationId` below.
      const defaultVar = variations?.find((v) => v.name === "ברירת מחדל");
      if (!defaultVar) {
        toast.error(t("المنتج غير متوفر", "המוצר אינו זמין"));
        return;
      }
      variationId = defaultVar.id;
      variationName = activeBundleVariation.name;
    } else if (isBundle) {
      // simple_bundle — use ONLY the canonical "ברירת מחדל" variation.
      const defaultVar = variations?.find((v) => v.name === "ברירת מחדל");
      if (!defaultVar) {
        toast.error(t("المنتج غير متوفر", "המוצר אינו זמין"));
        return;
      }
      variationId = defaultVar.id;
    } else if (isVariable && activeVariation) {
      variationId = activeVariation.id;
      variationName = activeVariation.name_ar || activeVariation.name || "";
    } else if (variations && variations.length > 0) {
      const defaultVar = variations.find((v) => v.name === "ברירת מחדל");
      variationId = (defaultVar || variations[0]).id;
    } else {
      toast.error(t("المنتج غير متوفر", "המוצר אינו זמין"));
      return;
    }

    const productSku = product.sku || null;
    // SKU at the catalog item level — matches `g:id` in the Meta feed.
    // Priority: bundle_variation.sku → product_variation.sku → product.sku.
    const itemSku =
      activeBundleVariation?.sku ||
      (isVariable ? activeVariation?.sku : null) ||
      (variations?.find((v) => v.name === "ברירת מחדל")?.sku) ||
      product.sku ||
      null;

    for (let i = 0; i < quantity; i++) {
      addItem({
        variationId,
        productId: product.id,
        productName: displayName,
        variationName,
        price,
        imageUrl: activeVariation?.image_url || product.image_url,
        shippingPrice: Number((product as any).shipping_price || 0),
        bundleVariationId: activeBundleVariation?.id || undefined,
        // Mirror the AddToCart SKU exactly so InitiateCheckout/Purchase
        // events send the same content_ids as the feed's g:id.
        sku: itemSku,
        catalogId: productSku,
      }, 1);
    }
    // Meta Pixel: AddToCart — send the variation-level SKU so it matches the
    // catalog item; `contents` carries quantity for accurate value reporting.
    if (itemSku) {
      fbq("AddToCart", {
        content_ids: [itemSku],
        contents: [{ id: itemSku, quantity }],
        content_name: displayName,
        content_type: "product",
        value: price * quantity,
        currency: "ILS",
      });
      // TikTok Pixel: AddToCart
      ttq("AddToCart", {
        contents: [{
          content_id: itemSku,
          content_type: "product",
          content_name: displayName,
          price,
          quantity,
        }],
        value: price * quantity,
        currency: "ILS",
      });
      // GA4: add_to_cart
      gaAddToCart(price * quantity, [{
        item_id: itemSku,
        item_name: displayName,
        item_variant: variationName || undefined,
        price,
        quantity,
      }]);
    }
    toast.success(t("تمت الإضافة إلى السلة", "נוסף לסל"));
  };

  const seoPath = `/product/${(product as any).slug || product.product_number || product.id}`;
  const metaTitleOverride =
    lang === "he"
      ? (product as any).meta_title_he || (product as any).meta_title
      : (product as any).meta_title || (product as any).meta_title_he;
  const metaDescOverride =
    lang === "he"
      ? (product as any).meta_description_he || (product as any).meta_description
      : (product as any).meta_description || (product as any).meta_description_he;
  const seoDescription =
    metaDescOverride ||
    (lang === "he"
      ? product.short_description || product.short_description_ar || product.description || product.description_ar
      : product.short_description_ar || product.short_description || product.description_ar || product.description);
  const seoPrice = effectivePrice(product.sale_price, (product as any).compare_at_price).price;

  return (
    <div className="container pt-6 pb-24 md:py-12">
      <Seo
        title={metaTitleOverride || displayName}
        description={seoDescription}
        path={seoPath}
        image={displayImage}
        type="product"
        jsonLd={{
          "@context": "https://schema.org",
          "@type": "Product",
          name: displayName,
          image: displayImage ? [displayImage] : undefined,
          sku: product.sku || undefined,
          brand: { "@type": "Brand", name: "ELWEJHA" },
          offers: {
            "@type": "Offer",
            url: `https://elwejha.co.il${lang === "he" ? "/he" : ""}${seoPath}`,
            priceCurrency: "ILS",
            price: Number(seoPrice).toFixed(2),
            availability: "https://schema.org/InStock",
          },
        }}
      />
      <WebBreadcrumb
        items={[
          { label: t("المتجر", "חנות"), to: "/shop" },
          ...((product as any).categories
            ? [{
                label: t((product as any).categories.name, (product as any).categories.name_he),
                to: (product as any).categories.slug || (product as any).categories.category_number
                  ? `/category/${(product as any).categories.slug || (product as any).categories.category_number}`
                  : undefined,
              }]
            : []),
          { label: displayName },
        ]}
      />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-12">
        {/* Image */}
        <div>
          <div className="bg-card rounded-xl border border-border overflow-hidden mb-4 flex items-center justify-center min-h-[300px] md:min-h-[400px]">
            {displayImage ? (
              <img
                src={resizedImage(displayImage, 1200)}
                srcSet={imageSrcSet(displayImage, [600, 900, 1200])}
                sizes="(min-width: 768px) 50vw, 100vw"
                alt={displayName}
                loading="eager"
                className="w-full h-auto max-h-[600px] object-contain rounded-xl"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                <svg className="w-24 h-24" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" />
                </svg>
              </div>
            )}
          </div>
          {allImages.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1 snap-x scrollbar-thin">
              {allImages.map((img, i) => (
                <button
                  key={i}
                  onClick={() => setMainImage(img)}
                  className={`w-16 h-16 md:w-20 md:h-20 shrink-0 snap-start rounded-lg overflow-hidden border-2 transition-all ${
                    (mainImage || allImages[0]) === img ? "border-primary ring-2 ring-primary/20" : "border-border hover:border-primary/50"
                  }`}
                >
                  <img src={resizedImage(img, 160)} alt={`${displayName} ${i + 1}`} loading="lazy" className="w-full h-full object-contain" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Details */}
        <div className="flex flex-col justify-center">
          <div className="flex items-start justify-between gap-2 mb-4">
            <h1 className="text-2xl md:text-3xl font-bold">{displayName}</h1>
            <ShareProductButton productKey={(product as any).slug || product.product_number} productName={displayName} />
          </div>
          {(() => {
            const shortDesc = lang === "he"
              ? product.short_description
              : (product.short_description_ar || product.short_description);
            return shortDesc ? (
              <div
                className="text-foreground font-medium leading-relaxed mb-3 prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: shortDesc }}
              />
            ) : null;
          })()}

          <div className="flex items-center gap-3 mb-6 flex-wrap">
            <span className="text-3xl font-black text-primary">₪{price.toFixed(2)}</span>
            {comparePrice && (
              <>
                <span className="text-lg text-muted-foreground line-through">₪{comparePrice.toFixed(2)}</span>
                <span className="bg-primary text-primary-foreground text-xs font-bold px-2 py-0.5 rounded-full">
                  -{discountPercent}%
                </span>
              </>
            )}
          </div>

          {(deliveryEnabled || pickupEnabled || (creditEnabled && maxInstallments > 1)) && (
            <div className="text-sm text-muted-foreground -mt-4 mb-6 space-y-1">
              {(deliveryEnabled || pickupEnabled) && (
                <p>
                  {deliveryEnabled && (shippingPrice > 0
                    ? t(`توصيل ₪${shippingPrice}`, `משלוח ₪${shippingPrice}`)
                    : t("توصيل مجاني", "משלוח חינם"))}
                  {deliveryEnabled && pickupEnabled && ", "}
                  {pickupEnabled && t("استلام ذاتي مجاناً", "איסוף עצמי חינם")}
                </p>
              )}
              {creditEnabled && maxInstallments > 1 && (
                <p>{t(`إمكانية الدفع حتى ${maxInstallments} دفعات ببطاقة الائتمان`, `אפשרות לשלם עד ${maxInstallments} תשלומים בכרטיס אשראי`)}</p>
              )}
            </div>
          )}

          {/* Regular product variations */}
          {isVariable && variations && (
            <div className="mb-6">
              <span className="text-sm font-medium mb-2 block">{t("اختر النوع:", "בחר סוג:")}</span>
              <div className="flex flex-wrap gap-2">
              {variations.map((v) => {
                  const vOutOfStock = inventoryStock ? (inventoryStock.get(v.id) || 0) <= 0 : false;
                  return (
                    <button
                      key={v.id}
                      onClick={() => !vOutOfStock && setSelectedVariation(v.id)}
                      disabled={vOutOfStock}
                      className={`px-4 py-2 rounded-lg border text-sm font-medium transition-all ${
                        vOutOfStock
                          ? "opacity-50 cursor-not-allowed border-border"
                          : (selectedVariation || variations[0].id) === v.id
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border hover:border-primary/50"
                      }`}
                    >
                      {lang === "he" ? (v.name || v.name_ar) : (v.name_ar || v.name)}
                      {vOutOfStock && t(" (غير متوفر)", " (אזל)")}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Bundle variations */}
          {isVariableBundle && bundleVariations && (
            <div className="mb-6">
              <span className="text-sm font-medium mb-2 block">{t("اختر الطقم:", "בחר ערכה:")}</span>
              <div className="flex flex-wrap gap-2">
                {bundleVariations.map((bv) => {
                  const bvStock = bundleStockResult?.variations?.get(bv.id);
                  const bvOutOfStock = bvStock ? !bvStock.inStock : false;
                  return (
                    <button
                      key={bv.id}
                      onClick={() => !bvOutOfStock && setSelectedVariation(bv.id)}
                      disabled={bvOutOfStock}
                      className={`px-4 py-2 rounded-lg border text-sm font-medium transition-all ${
                        bvOutOfStock
                          ? "opacity-50 cursor-not-allowed border-border"
                          : (selectedVariation || bundleVariations[0].id) === bv.id
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border hover:border-primary/50"
                      }`}
                    >
                      {lang === "he" ? ((bv as any).name_he || bv.name) : (bv.name)}
                      {" - ₪"}
                      {effectivePrice(bv.price, (bv as any).compare_at_price, product.sale_price, productCompare).price.toFixed(2)}
                      {bvOutOfStock && t(" (غير متوفر)", " (אזל)")}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4 mb-6">
            <div className="flex items-center border border-border rounded-lg self-start">
              <button onClick={() => setQuantity(Math.max(1, quantity - 1))} className="p-2 hover:bg-muted transition-colors">
                <Minus className="w-4 h-4" />
              </button>
              <span className="px-4 font-bold">{quantity}</span>
              <button onClick={() => setQuantity(quantity + 1)} className="p-2 hover:bg-muted transition-colors">
                <Plus className="w-4 h-4" />
              </button>
            </div>
            <Button
              size="lg"
              className="w-full sm:flex-1 bg-gold text-gold-foreground hover:bg-gold/90 font-bold"
              onClick={handleAddToCart}
              disabled={isOutOfStock}
            >
              <ShoppingCart className="w-4 h-4 ml-2" />
              {isOutOfStock ? t("غير متوفر", "אזל מהמלאי") : t("أضف إلى السلة", "הוסף לסל")}
            </Button>
          </div>

          {lang === "he" ? (
            product.description && (
              <div className="text-muted-foreground leading-relaxed mb-6 prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: product.description }} />
            )
          ) : (
            product.description_ar ? (
              <div className="text-muted-foreground leading-relaxed mb-6 prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: product.description_ar }} />
            ) : product.description ? (
              <div className="text-muted-foreground leading-relaxed mb-6 prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: product.description }} />
            ) : null
          )}
        </div>
      </div>

      <RelatedProductsSection productId={product.id} />

      {/* Mobile: price + add-to-cart pinned above the bottom nav, so the
          button is reachable without scrolling past the gallery. */}
      <div className="md:hidden fixed inset-x-0 bottom-14 z-40 bg-card/95 backdrop-blur border-t border-border px-4 py-2 flex items-center gap-3">
        <div className="flex flex-col leading-tight">
          <span className="text-lg font-black text-primary">₪{price.toFixed(2)}</span>
          {comparePrice && (
            <span className="text-xs text-muted-foreground line-through">₪{comparePrice.toFixed(2)}</span>
          )}
        </div>
        <Button
          className="flex-1 bg-gold text-gold-foreground hover:bg-gold/90 font-bold"
          onClick={handleAddToCart}
          disabled={isOutOfStock}
        >
          <ShoppingCart className="w-4 h-4 ml-2" />
          {isOutOfStock ? t("غير متوفر", "אזל מהמלאי") : t("أضف إلى السلة", "הוסף לסל")}
        </Button>
      </div>
    </div>
  );
}

function ShareProductButton({ productKey, productName }: { productKey: string | number; productName: string }) {
  const [copied, setCopied] = useState(false);
  const { t } = useLanguage();
  const shareUrl = `https://elwejha.co.il/product/${productKey}`;

  const handleShare = async () => {
    // Try native share first (mobile)
    if (navigator.share) {
      try {
        await navigator.share({ title: productName, url: shareUrl });
        return;
      } catch {}
    }
    // Fallback: copy to clipboard
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    toast.success(t("تم نسخ رابط المنتج", "הקישור הועתק"));
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      onClick={handleShare}
      className="p-2 rounded-lg border border-border hover:bg-accent transition-colors shrink-0"
      title={t("مشاركة المنتج", "שתף מוצר")}
    >
      {copied ? <Check className="h-5 w-5 text-green-500" /> : <Share2 className="h-5 w-5" />}
    </button>
  );
}
