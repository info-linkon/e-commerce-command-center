import { useState, useMemo } from "react";
import { Search, ShoppingCart, Plus, Minus, Trash2, Package, Percent, BadgeDollarSign, CalendarIcon, Tag, Copy, Check, Gift } from "lucide-react";
import { format } from "date-fns";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isValidIsraeliId, normalizeIsraeliId } from "@/lib/israeli-id";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerFooter } from "@/components/ui/drawer";
import { Switch } from "@/components/ui/switch";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCreateOrder } from "@/hooks/useOrders";
import { useCategories } from "@/hooks/useCategories";
import { useDeliveryCompanies } from "@/hooks/useDeliveryCompanies";
import { useCashRegisters } from "@/hooks/useCashRegisters";
import { useBundlesStockBatch } from "@/hooks/useBundleStock";
import { useIsMobile } from "@/hooks/use-mobile";
import { toast } from "sonner";
import { copyText } from "@/lib/clipboard";
import { ORDER_CHANNELS, saveOrderChannel, type OrderChannel } from "@/lib/order-channel";
import { matchBundles, type BundleComposition } from "@/lib/pos-bundle-match";

interface CartItem {
  // For regular products: variation_id is the product variation UUID. The cart key uses this id.
  // For custom (general) items: variation_id is undefined and `cart_uid` is used as the React key + identifier.
  variation_id?: string;
  variation_name: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  bundle_variation_id?: string;
  is_custom?: boolean;
  cart_uid: string;
  /** Given free: unit_price is 0, original_price keeps the list price for display. */
  is_gift?: boolean;
  original_price?: number;
  /** Set on a bundle line the POS formed automatically from loose items. */
  auto_bundle_key?: string;
  /** The loose items one auto-bundle replaced, to split it back. */
  parts?: { variation_id: string; variation_name: string; product_name: string; unit_price: number; quantity: number }[];
}

interface GroupedProduct {
  product_id: string;
  product_name: string;
  category_id: string | null;
  image_url: string | null;
  variations: { id: string; name: string; price: number; bundle_variation_id?: string }[];
  isBundle?: boolean;
  /** false for a bundle hidden from the website (still sellable at the POS). */
  isPublished?: boolean;
}

const PosPage = () => {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showCreateOrder, setShowCreateOrder] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  // Order in a company's name (invoice issued to the company with its ח.פ).
  const [isCompany, setIsCompany] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [companyTaxId, setCompanyTaxId] = useState("");
  // Customer's language — picks the SMS template / order page language.
  const [customerLang, setCustomerLang] = useState<"ar" | "he">("ar");
  const [shippingCity, setShippingCity] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  const [shippingAddress, setShippingAddress] = useState("");
  const [deliveryMethod, setDeliveryMethod] = useState<string>("pickup");
  const [orderChannel, setOrderChannel] = useState<OrderChannel | "">("");
  const [paymentMethod, setPaymentMethod] = useState<string>("cash");
  const [cashRegisterId, setCashRegisterId] = useState<string>("");
  const [splitMode, setSplitMode] = useState<boolean>(false);
  type SplitLine = { amount: string; method: "cash" | "credit" | "bit"; cash_register_id: string; reference: string };
  const [splitLines, setSplitLines] = useState<SplitLine[]>([]);
  const [variationPicker, setVariationPicker] = useState<GroupedProduct | null>(null);
  const [discountType, setDiscountType] = useState<"none" | "percent" | "fixed">("none");
  const [discountValue, setDiscountValue] = useState<number>(0);
  const [shippingPrice, setShippingPrice] = useState<number>(0);
  const [orderDate, setOrderDate] = useState<Date>(new Date());
  const [customItemOpen, setCustomItemOpen] = useState(false);
  const [customItemPrice, setCustomItemPrice] = useState<string>("");
  const [customItemName, setCustomItemName] = useState<string>("");
  // Payment link created by the "send link to customer" option — shown so it can
  // also be copied and sent by hand (WhatsApp, etc.).
  const [paymentLinkInfo, setPaymentLinkInfo] = useState<{
    orderNumber: number;
    url: string;
    smsSent: boolean;
    smsError?: string;
  } | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  const createOrder = useCreateOrder();
  const { data: categories } = useCategories();
  const { data: deliveryCompanies } = useDeliveryCompanies(true);
  const { data: cashRegisters } = useCashRegisters();

  const { data: variations } = useQuery({
    queryKey: ["pos-variations"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("product_variations")
        .select("*, products(name, name_ar, image_url, category_id, is_published, product_type, sale_price, compare_at_price)")
        .order("name");
      if (error) throw error;
      return data;
    },
  });

  const { data: allBundles } = useQuery({
    queryKey: ["pos-bundles"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bundles")
        .select("id, bundle_type, product_id, products(name, name_ar, image_url, category_id, sale_price, compare_at_price, is_published)");
      if (error) throw error;
      const variableBundleIds = (data || []).filter(b => b.bundle_type === "variable_bundle").map(b => b.id);
      let bundleVars: any[] = [];
      if (variableBundleIds.length > 0) {
        const { data: bv } = await supabase
          .from("bundle_variations")
          .select("id, name, price, compare_at_price, bundle_id")
          .in("bundle_id", variableBundleIds)
          .order("name");
        bundleVars = bv || [];
      }
      // Fetch product_variations for all bundle products so we can use real variation_ids in orders
      const productIds = (data || []).map(b => b.product_id);
      let bundleProductVariations: any[] = [];
      if (productIds.length > 0) {
        const { data: pvs } = await supabase
          .from("product_variations")
          .select("id, product_id, name, price, compare_at_price")
          .in("product_id", productIds)
          .order("name");
        bundleProductVariations = pvs || [];
      }
      // Contents of each bundle (simple: bundle_items; variable: per option) for auto-bundling.
      const allIds = (data || []).map(b => b.id);
      const [{ data: bItems }, { data: bvItems }] = await Promise.all([
        allIds.length
          ? supabase.from("bundle_items").select("bundle_id, variation_id, quantity").in("bundle_id", allIds)
          : Promise.resolve({ data: [] as any[] }),
        bundleVars.length
          ? supabase.from("bundle_variation_items").select("bundle_variation_id, variation_id, quantity").in("bundle_variation_id", bundleVars.map((b: any) => b.id))
          : Promise.resolve({ data: [] as any[] }),
      ]);
      return { bundles: data || [], bundleVars, bundleProductVariations, bundleItems: bItems || [], bundleVariationItems: bvItems || [] };
    },
  });

  const bundleIds = useMemo(() => (allBundles?.bundles || []).map(b => b.id), [allBundles]);
  const { data: bundleStockData } = useBundlesStockBatch(bundleIds);

  const groupedProducts = useMemo(() => {
    const map = new Map<string, GroupedProduct>();
    // Apply the same "effective sale price" rule as the storefront:
    // - variation price falls back to product.sale_price when 0/missing
    // - auto-swap with compare_at_price when the compare value is actually lower
    const effectivePrice = (rawPrice: number, rawCompare: number) => {
      const p = Number(rawPrice) || 0;
      const c = Number(rawCompare) || 0;
      if (c > 0 && p > 0 && c < p) return c;
      if (c > 0 && p <= 0) return c;
      return p;
    };
    if (variations) {
      for (const v of variations) {
        const product = v.products as any;
        if (!product) continue;
        const pid = v.product_id;
        const isBundleProduct = allBundles?.bundles.some(b => b.product_id === pid);
        if (isBundleProduct) continue;
        if (!map.has(pid)) {
          map.set(pid, { product_id: pid, product_name: product.name_ar || product.name, image_url: product.image_url, category_id: product.category_id, variations: [] });
        }
        // Canonical rule (same as WebProductPage + web-create-order):
        //  - simple product: the hidden "ברירת מחדל" variation price is only an
        //    inventory placeholder -> trust products.sale_price.
        //  - variable product: variation price wins when > 0, else product.sale_price.
        //  - then auto-swap with compare_at_price when compare is lower.
        const rawVarPrice = Number(v.price) || 0;
        const prodSale = Number(product.sale_price) || 0;
        const isVariable = String(product.product_type || "simple") === "variable";
        let vPrice: number;
        if (isVariable) vPrice = rawVarPrice > 0 ? rawVarPrice : prodSale;
        else vPrice = prodSale > 0 ? prodSale : rawVarPrice;
        const vCompare = isVariable
          ? (Number((v as any).compare_at_price) || Number(product.compare_at_price) || 0)
          : (Number(product.compare_at_price) || Number((v as any).compare_at_price) || 0);
        map.get(pid)!.variations.push({ id: v.id, name: v.name, price: effectivePrice(vPrice, vCompare) });
      }
    }
    if (allBundles) {
      const bpvs = allBundles.bundleProductVariations || [];
      for (const bundle of allBundles.bundles) {
        const product = bundle.products as any;
        // Hidden bundles stay sellable at the POS, like hidden products.
        if (!product) continue;
        const isPublished = product.is_published !== false;
        const pid = bundle.product_id;
        // Get the product_variations for this bundle's product
        const productVars = bpvs.filter((pv: any) => pv.product_id === pid);
        const prodPrice = Number(product.sale_price) || 0;
        const prodCompare = Number(product.compare_at_price) || 0;
        const bundleBasePrice = effectivePrice(prodPrice, prodCompare);
        if (bundle.bundle_type === "simple_bundle") {
          // Use the first product_variation if available, otherwise skip (can't create order without one)
          const firstVar = productVars[0];
          if (productVars.length <= 1) {
            map.set(pid, {
              product_id: pid, product_name: product.name_ar || product.name, image_url: product.image_url, category_id: product.category_id,
              variations: [{ id: firstVar?.id || bundle.id, name: product.name_ar || product.name, price: bundleBasePrice }],
              isBundle: true,
              isPublished,
            });
          } else {
            // Multiple variations on a simple bundle product — show them all
            map.set(pid, {
              product_id: pid, product_name: product.name_ar || product.name, image_url: product.image_url, category_id: product.category_id,
              variations: productVars.map((pv: any) => ({ id: pv.id, name: pv.name, price: bundleBasePrice })),
              isBundle: true,
              isPublished,
            });
          }
        } else {
          // Variable bundle — use bundle_variations and map to default product_variation
          const bvs = allBundles.bundleVars.filter(bv => bv.bundle_id === bundle.id);
          const defaultProductVar = bpvs.find((pv: any) => pv.product_id === pid);
          if (bvs.length > 0 && defaultProductVar) {
            map.set(pid, {
              product_id: pid, product_name: product.name_ar || product.name, image_url: product.image_url, category_id: product.category_id,
              variations: bvs.map(bv => {
                const bvPrice = Number(bv.price) > 0 ? Number(bv.price) : prodPrice;
                const bvCompare = Number((bv as any).compare_at_price) || prodCompare;
                return { id: defaultProductVar.id, name: bv.name, price: effectivePrice(bvPrice, bvCompare), bundle_variation_id: bv.id };
              }),
              isBundle: true,
              isPublished,
            });
          }
        }
      }
    }
    return Array.from(map.values());
  }, [variations, allBundles]);

  const filtered = useMemo(() => {
    return groupedProducts.filter((p) => {
      const matchSearch = !search || p.product_name.toLowerCase().includes(search.toLowerCase()) || p.variations.some(v => v.name.toLowerCase().includes(search.toLowerCase()));
      const matchCategory = categoryFilter === "all" || p.category_id === categoryFilter;
      return matchSearch && matchCategory;
    });
  }, [groupedProducts, search, categoryFilter]);

  const getBundleInfo = (productId: string) => {
    const bundle = allBundles?.bundles.find(b => b.product_id === productId);
    if (!bundle || !bundleStockData) return null;
    if (bundle.bundle_type === "simple_bundle") {
      const stock = bundleStockData.simpleStock?.get(bundle.id);
      return { bundleId: bundle.id, type: bundle.bundle_type, inStock: stock?.inStock ?? true, maxQuantity: stock?.maxQuantity ?? 0 };
    }
    const varStock = bundleStockData.variableStock?.get(bundle.id);
    const anyInStock = varStock ? [...varStock.values()].some(s => s.inStock) : true;
    return { bundleId: bundle.id, type: bundle.bundle_type, inStock: anyInStock, variationStock: varStock };
  };

  // Bundles the POS can form automatically from loose items in the cart.
  const { compositions, bundleVariationIds } = useMemo(() => {
    const out: BundleComposition[] = [];
    const ids = new Set<string>((allBundles?.bundleProductVariations || []).map((pv: any) => pv.id));
    for (const gp of groupedProducts) {
      // Only bundles live on the website are formed automatically (not hidden drafts).
      if (!gp.isBundle || gp.isPublished === false) continue;
      const bundle = allBundles?.bundles.find(b => b.product_id === gp.product_id);
      if (!bundle) continue;
      for (const v of gp.variations) {
        const components = v.bundle_variation_id
          ? (allBundles?.bundleVariationItems || []).filter((i: any) => i.bundle_variation_id === v.bundle_variation_id)
          : (allBundles?.bundleItems || []).filter((i: any) => i.bundle_id === bundle.id);
        // A bundle that lists its own sellable variation can't be formed from loose items.
        if (components.length === 0 || components.some((c: any) => ids.has(c.variation_id))) continue;
        out.push({
          key: v.bundle_variation_id || v.id,
          label: gp.product_name,
          optionName: v.bundle_variation_id ? v.name : undefined,
          variation_id: v.id,
          bundle_variation_id: v.bundle_variation_id,
          price: v.price,
          components: components.map((c: any) => ({ variation_id: c.variation_id, quantity: Number(c.quantity) || 1 })),
        });
      }
    }
    return { compositions: out, bundleVariationIds: ids };
  }, [groupedProducts, allBundles]);

  const [declinedBundles, setDeclinedBundles] = useState<Set<string>>(new Set());

  /** Replace loose items that make up a full bundle with the bundle at its price. */
  const autoBundle = (items: CartItem[], declined: Set<string> = declinedBundles): CartItem[] => {
    const isLoose = (c: CartItem) =>
      !!c.variation_id && !c.is_custom && !c.is_gift && !c.auto_bundle_key && !c.bundle_variation_id && !bundleVariationIds.has(c.variation_id);
    const loose = items.filter(isLoose);
    if (loose.length === 0 || compositions.length === 0) return items;
    const { matches } = matchBundles(
      loose.map((c) => ({ variation_id: c.variation_id!, quantity: c.quantity, unit_price: c.unit_price })),
      compositions,
      declined,
    );
    if (matches.length === 0) return items;

    let next = items.map((c) => ({ ...c }));
    for (const m of matches) {
      const parts: NonNullable<CartItem["parts"]> = [];
      for (const comp of m.composition.components) {
        let need = comp.quantity * m.times;
        const perBundle = comp.quantity;
        for (const line of next) {
          if (need <= 0) break;
          if (!isLoose(line) || line.variation_id !== comp.variation_id) continue;
          const take = Math.min(line.quantity, need);
          line.quantity -= take;
          need -= take;
          if (!parts.some((p) => p.variation_id === comp.variation_id)) {
            parts.push({ variation_id: comp.variation_id, variation_name: line.variation_name, product_name: line.product_name, unit_price: line.unit_price, quantity: perBundle });
          }
        }
      }
      next = next.filter((c) => c.quantity > 0);
      const uid = `auto-${m.composition.key}`;
      const existing = next.find((c) => c.cart_uid === uid);
      if (existing) existing.quantity += m.times;
      else next.push({
        cart_uid: uid,
        variation_id: m.composition.variation_id,
        bundle_variation_id: m.composition.bundle_variation_id,
        variation_name: m.composition.optionName || "",
        product_name: m.composition.label,
        quantity: m.times,
        unit_price: m.composition.price,
        auto_bundle_key: m.composition.key,
        parts,
      });
      toast.success(`נוצר מארז אוטומטית: ${m.composition.label}${m.times > 1 ? ` ×${m.times}` : ""} — חיסכון ₪${(m.savingEach * m.times).toFixed(2)}`);
    }
    return next;
  };

  const commitCart = (items: CartItem[]) => setCart(autoBundle(items));

  /** Split an auto-formed bundle back into its items and don't re-form it in this sale. */
  const breakBundle = (uid: string) => {
    const line = cart.find((c) => c.cart_uid === uid);
    if (!line?.auto_bundle_key) return;
    const declined = new Set(declinedBundles).add(line.auto_bundle_key);
    setDeclinedBundles(declined);
    let next = cart.filter((c) => c.cart_uid !== uid);
    for (const p of line.parts || []) {
      const qty = p.quantity * line.quantity;
      const existing = next.find((c) => c.variation_id === p.variation_id && !c.is_gift && !c.auto_bundle_key && !c.bundle_variation_id);
      if (existing) next = next.map((c) => (c === existing ? { ...c, quantity: c.quantity + qty } : c));
      else next.push({ cart_uid: p.variation_id, variation_id: p.variation_id, variation_name: p.variation_name, product_name: p.product_name, quantity: qty, unit_price: p.unit_price });
    }
    setCart(next);
  };

  /** Mark a line as a gift (price 0, shown as gift) or back to its price. */
  const toggleGift = (uid: string) => {
    const line = cart.find((c) => c.cart_uid === uid);
    if (!line) return;
    if (line.is_gift) {
      // Back to a priced line; merge into an existing priced line of the same item.
      const restored = { ...line, is_gift: false, unit_price: line.original_price ?? line.unit_price, original_price: undefined, cart_uid: line.cart_uid.replace(/-gift$/, "") };
      const other = cart.find((c) => c !== line && c.cart_uid === restored.cart_uid);
      const next = other
        ? cart.filter((c) => c !== line).map((c) => (c === other ? { ...c, quantity: c.quantity + line.quantity } : c))
        : cart.map((c) => (c === line ? restored : c));
      commitCart(next);
      return;
    }
    // One unit becomes a gift; the rest stay priced.
    const giftUid = `${line.cart_uid}-gift`;
    const giftLine = cart.find((c) => c.cart_uid === giftUid);
    let next = line.quantity > 1
      ? cart.map((c) => (c === line ? { ...c, quantity: c.quantity - 1 } : c))
      : cart.filter((c) => c !== line);
    if (giftLine) next = next.map((c) => (c === giftLine ? { ...c, quantity: c.quantity + 1 } : c));
    else next = [...next, { ...line, cart_uid: giftUid, quantity: 1, is_gift: true, original_price: line.unit_price, unit_price: 0, auto_bundle_key: undefined, parts: undefined }];
    setCart(next);
  };

  const subtotal = useMemo(() => cart.reduce((sum, item) => sum + item.quantity * item.unit_price, 0), [cart]);

  const discountAmount = useMemo(() => {
    if (discountType === "none" || discountValue <= 0) return 0;
    if (discountType === "percent") return Math.min(subtotal * (discountValue / 100), subtotal);
    return Math.min(discountValue, subtotal);
  }, [discountType, discountValue, subtotal]);

  const total = subtotal - discountAmount + shippingPrice;

  const addToCart = (variation: { id: string; name: string; price: number; bundle_variation_id?: string }, productName: string) => {
    const uid = variation.id + (variation.bundle_variation_id || "");
    const existing = cart.find((c) => c.cart_uid === uid);
    if (existing) {
      commitCart(cart.map((c) => (c.cart_uid === uid ? { ...c, quantity: c.quantity + 1 } : c)));
    } else {
      commitCart([...cart, { cart_uid: uid, variation_id: variation.id, variation_name: variation.name, product_name: productName, quantity: 1, unit_price: variation.price, bundle_variation_id: variation.bundle_variation_id }]);
    }
  };

  const addCustomItem = () => {
    const name = customItemName.trim();
    const price = parseFloat(customItemPrice);
    if (!name) {
      toast.error("כתוב מה הפריט");
      return;
    }
    if (!price || price <= 0) {
      toast.error("הכנס מחיר חוקי");
      return;
    }
    const uid = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setCart([...cart, {
      cart_uid: uid,
      variation_id: undefined,
      variation_name: "",
      product_name: name,
      quantity: 1,
      unit_price: price,
      is_custom: true,
    }]);
    setCustomItemPrice("");
    setCustomItemName("");
    setCustomItemOpen(false);
  };

  const handleProductClick = (product: GroupedProduct) => {
    if (product.variations.length === 1) {
      addToCart(product.variations[0], product.product_name);
    } else {
      setVariationPicker(product);
    }
  };

  const handleVariationSelect = (variation: { id: string; name: string; price: number }) => {
    if (variationPicker) {
      addToCart(variation, variationPicker.product_name);
      setVariationPicker(null);
    }
  };

  const updateQuantity = (uid: string, delta: number) => {
    commitCart(cart.map((c) => {
      if (c.cart_uid !== uid) return c;
      const newQ = c.quantity + delta;
      return newQ <= 0 ? c : { ...c, quantity: newQ };
    }));
  };

  const setQuantity = (uid: string, qty: number) => {
    if (qty <= 0) {
      setCart(cart.filter((c) => c.cart_uid !== uid));
      return;
    }
    commitCart(cart.map((c) => (c.cart_uid === uid ? { ...c, quantity: qty } : c)));
  };

  const removeFromCart = (uid: string) => {
    setCart(cart.filter((c) => c.cart_uid !== uid));
  };

  const openCreateOrder = () => {
    if (cart.length === 0) return;
    setCartDrawerOpen(false);
    setShowCreateOrder(true);
  };

  const handleCreateOrder = async () => {
    if (!customerName.trim()) { toast.error("שם לקוח הוא שדה חובה"); return; }
    if (!customerPhone.trim()) { toast.error("טלפון הוא שדה חובה"); return; }
    if (isCompany) {
      if (!companyName.trim()) { toast.error("שם החברה / העסק הוא שדה חובה"); return; }
      if (!isValidIsraeliId(companyTaxId)) { toast.error("מספר ח.פ / עוסק מורשה לא תקין — 9 ספרות"); return; }
    }
    if (!orderChannel) { toast.error("בחר מקור הזמנה"); return; }
    if (!splitMode && paymentMethod === "cash" && !cashRegisterId) { toast.error("בחר קופה לתשלום במזומן"); return; }

    // Split-payment validations
    if (splitMode) {
      if (splitLines.length === 0) { toast.error("הוסף לפחות שורת תשלום אחת"); return; }
      const amounts = splitLines.map((l) => parseFloat(l.amount));
      if (amounts.some((a) => !a || a <= 0)) { toast.error("כל שורת תשלום חייבת סכום חיובי"); return; }
      const sum = amounts.reduce((s, a) => s + a, 0);
      if (Math.abs(sum - total) > 0.01) { toast.error(`סך התשלומים (₪${sum.toFixed(2)}) שונה מסך ההזמנה (₪${total.toFixed(2)})`); return; }
      if (splitLines.some((l) => l.method === "cash" && !l.cash_register_id)) { toast.error("בחר קופה לכל שורת מזומן"); return; }
    }

    const { data: { user } } = await supabase.auth.getUser();
    const isHypLink = !splitMode && paymentMethod === "credit_link";
    const digitalPaymentAmount = splitMode
      ? splitLines
          .filter((l) => l.method === "credit" || l.method === "bit")
          .reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0)
      : isHypLink || paymentMethod === "credit"
      ? total
      : 0;

    try {
      const newOrder = await createOrder.mutateAsync({
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        company_name: isCompany ? companyName.trim() : null,
        company_tax_id: isCompany ? normalizeIsraeliId(companyTaxId) : null,
        lang: customerLang,
        shipping_city:
          shippingCity.trim() ||
          (deliveryMethod === "pickup" ? "איסוף עצמי" : undefined),
        shipping_address: shippingAddress.trim() || undefined,
        notes: orderNotes.trim() || undefined,
        total,
        // For HYP-link flow the order starts as pending_payment and the payment
        // row is created only after the customer actually pays (via hyp-verify).
        status: isHypLink ? "pending_payment" : "pending",
        source: "pos" as any,
        created_by: user?.id || undefined,
        payment_method: splitMode ? "split" : (isHypLink ? "credit" : paymentMethod),
        digital_payment_amount: digitalPaymentAmount,
        cash_register_id: !splitMode && paymentMethod === "cash" ? cashRegisterId : undefined,
        delivery_method: deliveryMethod,
        discount_type: discountType !== "none" ? discountType : undefined,
        discount_value: discountType !== "none" ? discountValue : undefined,
        discount_amount: discountType !== "none" ? discountAmount : undefined,
        shipping_cost: shippingPrice > 0 ? shippingPrice : undefined,
        created_at: orderDate.toISOString(),
        skip_auto_payment: isHypLink,
        payments: splitMode
          ? splitLines.map((l) => ({
              amount: parseFloat(l.amount),
              payment_method: l.method,
              cash_register_id: l.method === "cash" ? l.cash_register_id : undefined,
              reference: l.reference || undefined,
            }))
          : undefined,
        items: cart.map((c) => ({
          variation_id: c.variation_id, // may be undefined for custom items — handled in useOrders
          quantity: c.quantity,
          unit_price: c.unit_price,
          total_price: c.quantity * c.unit_price,
          bundle_variation_id: c.bundle_variation_id || undefined,
          custom_name: c.is_custom ? c.product_name : undefined,
          // Always send the same keys on every line: in a bulk insert a key missing on
          // some lines is sent as NULL for them.
          is_gift: !!c.is_gift,
        })),
      } as any);

      if (!(await saveOrderChannel(newOrder.id, orderChannel))) {
        toast.warning("ההזמנה נוצרה, אבל מקור ההזמנה לא נשמר");
      }

      if (isHypLink) {
        // Send HYP payment link via SMS to the customer.
        const { data: linkData, error: linkErr } = await supabase.functions.invoke("hyp-payment-link", {
          body: { order_id: newOrder.id },
        });
        if (linkErr || linkData?.error) {
          toast.error(`הזמנה נוצרה אך לינק HYP לא נשלח: ${linkErr?.message || linkData?.error}`);
        } else {
          // Keep the link on screen so it can be copied and sent by hand too.
          if (linkData?.payment_url) {
            setPaymentLinkInfo({
              orderNumber: newOrder.order_number,
              url: linkData.payment_url,
              smsSent: !!linkData?.sms_sent,
              smsError: linkData?.sms_sent ? undefined : linkData?.sms_error || "שגיאה",
            });
            setLinkCopied(false);
          }
          if (linkData?.sms_sent) {
            toast.success("ההזמנה נוצרה ולינק תשלום נשלח ללקוח ב-SMS");
          } else {
            toast.warning(`הזמנה נוצרה. לינק נוצר אך SMS לא נשלח: ${linkData?.sms_error || "שגיאה"}`);
          }
        }
      } else {
        // Trigger SMS for new POS order (non-HYP path)
        supabase.functions.invoke("order-sms-trigger", {
          body: { order_id: newOrder.id, trigger_type: "order_created" },
        }).catch(console.error);
        toast.success("ההזמנה נוצרה ונשלחה לתהליך ההזמנות");
      }

      setCart([]);
      setDeclinedBundles(new Set());
      setShowCreateOrder(false);
      setCustomerName("");
      setCustomerPhone("");
      setIsCompany(false);
      setCompanyName("");
      setCompanyTaxId("");
      setCustomerLang("ar");
      setShippingCity("");
      setShippingAddress("");
      setOrderNotes("");
      setDeliveryMethod("pickup");
      setOrderChannel("");
      setPaymentMethod("cash");
      setCashRegisterId("");
      setSplitMode(false);
      setSplitLines([]);
      setDiscountType("none");
      setDiscountValue(0);
      setShippingPrice(0);
      setOrderDate(new Date());
      navigate("/crm/orders");
    } catch {
      toast.error("שגיאה ביצירת הזמנה");
    }
  };

  const priceDisplay = (vars: { price: number }[]) => {
    const prices = vars.map(v => v.price);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (min === max) return `₪${min.toFixed(2)}`;
    return `₪${min.toFixed(2)} - ₪${max.toFixed(2)}`;
  };

  // Cart content (shared between desktop panel and mobile drawer)
  const cartContent = (
    <>
      <ScrollArea className="flex-1 min-h-0 pl-2">
        {cart.length === 0 ? (
          <div className="text-center text-muted-foreground py-12 text-sm">העגלה ריקה</div>
        ) : (
          <div className="space-y-2">
            {cart.map((item) => (
              <div key={item.cart_uid} className="rounded-md border p-2 text-sm">
                <div className="flex justify-between items-start">
                  <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => removeFromCart(item.cart_uid)}>
                    <Trash2 className="h-3 w-3 text-destructive" />
                  </Button>
                  <div className="text-right flex-1">
                    <div className="font-medium flex items-center justify-end gap-1">
                      {item.product_name}
                      {item.is_custom && <Badge variant="secondary" className="text-[9px] px-1 py-0">כללי</Badge>}
                      {item.auto_bundle_key && <Badge variant="secondary" className="text-[9px] px-1 py-0">מארז אוטומטי</Badge>}
                    </div>
                    {item.variation_name && <div className="text-xs text-muted-foreground">{item.variation_name}</div>}
                    <div className="flex items-center justify-end gap-1 mt-1">
                      {item.auto_bundle_key && (
                        <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => breakBundle(item.cart_uid)} title="פרק את המארז לפריטים נפרדים">
                          פרק מארז
                        </Button>
                      )}
                      {!item.is_custom && (
                        <Button
                          variant={item.is_gift ? "default" : "ghost"}
                          size="sm"
                          className="h-6 px-2 text-[11px] gap-1"
                          onClick={() => toggleGift(item.cart_uid)}
                          title={item.is_gift ? "בטל מתנה" : "סמן יחידה אחת כמתנה"}
                        >
                          <Gift className="h-3 w-3" />
                          {item.is_gift ? "מתנה ✓" : "מתנה"}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between mt-2">
                  {item.is_gift ? (
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-primary">מתנה</span>
                      {!!item.original_price && <span className="text-xs text-muted-foreground line-through">₪{(item.quantity * item.original_price).toFixed(2)}</span>}
                    </div>
                  ) : (
                    <div className="font-bold">₪{(item.quantity * item.unit_price).toFixed(2)}</div>
                  )}
                  <div className="flex items-center gap-1">
                    <Button variant="outline" size="icon" className="h-6 w-6" onClick={() => updateQuantity(item.cart_uid, -1)}>
                      <Minus className="h-3 w-3" />
                    </Button>
                    <Input
                      type="number"
                      min={1}
                      value={item.quantity}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        if (!isNaN(v)) setQuantity(item.cart_uid, v);
                      }}
                      className="h-6 w-12 text-center text-sm px-1"
                      dir="ltr"
                    />
                    <Button variant="outline" size="icon" className="h-6 w-6" onClick={() => updateQuantity(item.cart_uid, 1)}>
                      <Plus className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
      <Separator className="my-3" />
      <div className="space-y-3">
        {/* Discount controls */}
        <div className="space-y-2">
          <div className="flex gap-1">
            <Button
              variant={discountType === "percent" ? "default" : "outline"}
              size="sm"
              className="flex-1 text-xs"
              onClick={() => { setDiscountType(discountType === "percent" ? "none" : "percent"); setDiscountValue(0); }}
            >
              <Percent className="h-3 w-3 ml-1" />
              הנחה %
            </Button>
            <Button
              variant={discountType === "fixed" ? "default" : "outline"}
              size="sm"
              className="flex-1 text-xs"
              onClick={() => { setDiscountType(discountType === "fixed" ? "none" : "fixed"); setDiscountValue(0); }}
            >
              <BadgeDollarSign className="h-3 w-3 ml-1" />
              הנחה ₪
            </Button>
          </div>
          {discountType !== "none" && (
            <Input
              type="number"
              min={0}
              max={discountType === "percent" ? 100 : subtotal}
              value={discountValue || ""}
              onChange={(e) => setDiscountValue(Number(e.target.value))}
              placeholder={discountType === "percent" ? "אחוז הנחה" : "סכום הנחה"}
              className="text-center h-8 text-sm"
            />
          )}
        </div>

        {/* Subtotal + discount display */}
        {(discountAmount > 0 || shippingPrice > 0) && (
          <div className="space-y-1 text-sm">
            <div className="flex justify-between text-muted-foreground">
              <span>₪{subtotal.toFixed(2)}</span>
              <span>סכום ביניים</span>
            </div>
            {discountAmount > 0 && (
              <div className="flex justify-between text-green-600 font-medium">
                <span>-₪{discountAmount.toFixed(2)}</span>
                <span>הנחה {discountType === "percent" ? `(${discountValue}%)` : ""}</span>
              </div>
            )}
            {shippingPrice > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <span>₪{shippingPrice.toFixed(2)}</span>
                <span>משלוח</span>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-between text-lg font-bold">
          <span>₪{total.toFixed(2)}</span>
          <span>סה״כ</span>
        </div>
        <Button className="w-full" size="lg" onClick={openCreateOrder} disabled={cart.length === 0}>
          צור הזמנה
        </Button>
      </div>
    </>
  );

  return (
    <div className={`flex ${isMobile ? "flex-col" : ""} flex-1 min-h-0 h-[calc(100vh-7rem)] md:h-[calc(100vh-6rem)] gap-4`} dir="rtl">
      {/* Products Panel */}
      <div className="flex-1 flex flex-col min-w-0">
        <div className="flex gap-2 mb-3">
          <div className="relative flex-1">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="חיפוש מוצר..." value={search} onChange={(e) => setSearch(e.target.value)} className="pr-9" />
          </div>
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger className="w-24 sm:w-32"><SelectValue placeholder="קטגוריה" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">הכל</SelectItem>
              {categories?.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" onClick={() => { setCustomItemPrice(""); setCustomItemName(""); setCustomItemOpen(true); }} title="הוסף פריט כללי">
            <Tag className="h-4 w-4" />
          </Button>
        </div>

        <ScrollArea className="flex-1">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
            {filtered.map((product) => {
              const bundleInfo = getBundleInfo(product.product_id);
              const outOfStock = bundleInfo ? !bundleInfo.inStock : false;
              return (
                <button
                  key={product.product_id}
                  onClick={() => !outOfStock && handleProductClick(product)}
                  disabled={outOfStock}
                  className={`rounded-lg border bg-card p-2 text-right transition-colors text-sm relative flex flex-col items-center ${outOfStock ? "opacity-50 cursor-not-allowed" : "hover:bg-accent"}`}
                >
                  {product.isBundle && (
                    <Badge variant="secondary" className="absolute top-1 right-1 text-[10px] px-1.5 py-0 gap-0.5">
                      <Package className="h-2.5 w-2.5" />
                      מארז
                    </Badge>
                  )}
                  {product.isBundle && product.isPublished === false && (
                    <Badge variant="outline" className="absolute bottom-1 right-1 text-[10px] px-1.5 py-0 bg-background">לא באתר</Badge>
                  )}
                  {outOfStock && (
                    <Badge variant="destructive" className="absolute top-1 left-1 text-[10px] px-1.5 py-0">אזל</Badge>
                  )}
                  {product.image_url ? (
                    <img src={product.image_url} alt={product.product_name} className="w-12 h-12 rounded object-cover mt-1 mb-1" />
                  ) : (
                    <div className="w-12 h-12 rounded bg-muted flex items-center justify-center mt-1 mb-1">
                      <Package className="h-5 w-5 text-muted-foreground" />
                    </div>
                  )}
                  <div className="font-medium truncate w-full text-center">{product.product_name}</div>
                  {product.variations.length === 1 ? (
                    <div className="text-xs text-muted-foreground truncate">{product.variations[0].name}</div>
                  ) : (
                    <div className="text-xs text-primary font-medium">{product.variations.length} וריאציות</div>
                  )}
                  <div className="font-bold mt-1">{priceDisplay(product.variations)}</div>
                </button>
              );
            })}
          </div>
        </ScrollArea>
      </div>

      {/* Desktop: Cart Panel */}
      {!isMobile && (
        <Card className="w-80 flex flex-col shrink-0 min-h-0 overflow-hidden">
          <CardHeader className="pb-2 shrink-0">
            <CardTitle className="flex items-center gap-2 text-lg">
              <ShoppingCart className="h-5 w-5" />
              עגלה ({cart.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="flex-1 flex flex-col min-h-0 p-3 pt-0">
            {cartContent}
          </CardContent>
        </Card>
      )}

      {/* Mobile: FAB + Drawer */}
      {isMobile && (
        <>
          <Button
            className="fixed bottom-6 left-6 z-40 rounded-full h-14 w-14 shadow-lg"
            onClick={() => setCartDrawerOpen(true)}
          >
            <ShoppingCart className="h-5 w-5" />
            {cart.length > 0 && (
              <span className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full h-5 w-5 text-xs flex items-center justify-center">
                {cart.length}
              </span>
            )}
          </Button>
          <Drawer open={cartDrawerOpen} onOpenChange={setCartDrawerOpen}>
            <DrawerContent className="h-[85vh] flex flex-col" dir="rtl">
              <DrawerHeader className="shrink-0">
                <DrawerTitle className="flex items-center gap-2">
                  <ShoppingCart className="h-5 w-5" />
                  עגלה ({cart.length})
                </DrawerTitle>
              </DrawerHeader>
              <div className="flex-1 flex flex-col min-h-0 px-4 pb-4">
                {cartContent}
              </div>
            </DrawerContent>
          </Drawer>
        </>
      )}

      {/* Variation Picker */}
      <Dialog open={!!variationPicker} onOpenChange={(open) => !open && setVariationPicker(null)}>
        <DialogContent className="max-w-sm sm:max-w-sm" dir="rtl">
          <DialogHeader>
            <DialogTitle>{variationPicker?.product_name} — בחר וריאציה</DialogTitle>
          </DialogHeader>
          <div className="grid gap-2 max-h-[60vh] overflow-y-auto">
            {variationPicker?.variations.map((v) => {
              const bundleInfo = variationPicker ? getBundleInfo(variationPicker.product_id) : null;
              const varStock = bundleInfo?.type === "variable_bundle" && (bundleInfo as any).variationStock;
              const isVarOutOfStock = varStock ? !(varStock.get(v.id)?.inStock ?? true) : false;
              return (
                <button
                  key={v.id}
                  onClick={() => !isVarOutOfStock && handleVariationSelect(v)}
                  disabled={isVarOutOfStock}
                  className={`flex items-center justify-between p-3 rounded-lg border text-sm transition-colors ${isVarOutOfStock ? "opacity-50 cursor-not-allowed" : "hover:bg-accent"}`}
                >
                  <span className="font-bold">₪{v.price.toFixed(2)}</span>
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{v.name}</span>
                    {isVarOutOfStock && <Badge variant="destructive" className="text-[10px] px-1 py-0">אזל</Badge>}
                  </div>
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>

      {/* Create Order Dialog */}
      <Dialog open={showCreateOrder} onOpenChange={setShowCreateOrder}>
        <DialogContent className="max-w-md w-[95vw] sm:w-full max-h-[90vh] flex flex-col" dir="rtl">
          <DialogHeader>
            <DialogTitle>יצירת הזמנה - ₪{total.toFixed(2)}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-right overflow-y-auto flex-1 -mx-1 px-1">
            <div>
              <Label>תאריך ההזמנה *</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn("w-full justify-start text-right font-normal", !orderDate && "text-muted-foreground")}
                  >
                    <CalendarIcon className="ml-2 h-4 w-4" />
                    {orderDate ? format(orderDate, "dd/MM/yyyy") : "בחר תאריך"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={orderDate}
                    onSelect={(d) => d && setOrderDate(d)}
                    disabled={(date) => date > new Date()}
                    initialFocus
                    className={cn("p-3 pointer-events-auto")}
                  />
                </PopoverContent>
              </Popover>
            </div>
            <div>
              <Label>שם לקוח *</Label>
              <Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="text-right" dir="rtl" />
            </div>
            <div>
              <Label>טלפון *</Label>
              <Input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} type="tel" dir="ltr" className="text-left" />
            </div>
            <div className="rounded-md border p-3 space-y-3">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <Checkbox checked={isCompany} onCheckedChange={(v) => setIsCompany(v === true)} />
                <span className="text-sm font-medium">הזמנה על שם חברה / עוסק מורשה (חשבונית על שם העסק)</span>
              </label>
              {isCompany && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label>שם החברה / העסק *</Label>
                    <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="text-right" dir="rtl" />
                  </div>
                  <div>
                    <Label>ח.פ / מס׳ עוסק מורשה *</Label>
                    <Input
                      value={companyTaxId}
                      onChange={(e) => setCompanyTaxId(e.target.value)}
                      inputMode="numeric"
                      dir="ltr"
                      className={`text-left ${companyTaxId && !isValidIsraeliId(companyTaxId) ? "border-destructive" : ""}`}
                      placeholder="51-123456-7"
                    />
                    {companyTaxId && !isValidIsraeliId(companyTaxId) && (
                      <p className="text-xs text-destructive mt-1">מספר לא תקין</p>
                    )}
                  </div>
                </div>
              )}
            </div>
            <div>
              <Label>שפת הלקוח (להודעות SMS)</Label>
              <div className="grid grid-cols-2 gap-2 mt-1">
                <Button type="button" size="sm" variant={customerLang === "ar" ? "default" : "outline"} onClick={() => setCustomerLang("ar")}>
                  ערבית
                </Button>
                <Button type="button" size="sm" variant={customerLang === "he" ? "default" : "outline"} onClick={() => setCustomerLang("he")}>
                  עברית
                </Button>
              </div>
            </div>
            <div>
              <Label>הערות להזמנה</Label>
              <Input value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} className="text-right" dir="rtl" placeholder="הערה פנימית / בקשת לקוח" />
            </div>
            <div>
              <Label>עיר</Label>
              <Input value={shippingCity} onChange={(e) => setShippingCity(e.target.value)} className="text-right" dir="rtl" placeholder="לדוגמה: אום אל-פחם" />
            </div>
            <div>
              <Label>כתובת</Label>
              <Input value={shippingAddress} onChange={(e) => setShippingAddress(e.target.value)} className="text-right" dir="rtl" placeholder="רחוב, מספר בית" />
            </div>
            <Separator />
            <div>
              <Label>שיטת משלוח *</Label>
              <Select value={deliveryMethod} onValueChange={setDeliveryMethod} dir="rtl">
                <SelectTrigger dir="rtl" className="text-right"><SelectValue /></SelectTrigger>
                <SelectContent dir="rtl">
                  <SelectItem value="pickup">איסוף עצמי</SelectItem>
                  {deliveryCompanies?.map((dc) => (
                    <SelectItem key={dc.id} value={dc.id}>{dc.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>מקור ההזמנה *</Label>
              <Select value={orderChannel} onValueChange={(v) => setOrderChannel(v as OrderChannel)} dir="rtl">
                <SelectTrigger dir="rtl" className="text-right"><SelectValue placeholder="איך הלקוח הגיע?" /></SelectTrigger>
                <SelectContent dir="rtl">
                  {ORDER_CHANNELS.map((c) => (
                    <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>שיטת תשלום *</Label>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-muted-foreground">פצל בין מספר אמצעי תשלום</span>
                <div className="flex items-center gap-2">
                  <Label htmlFor="split-mode" className="text-xs cursor-pointer">פיצול תשלום</Label>
                  <Switch
                    id="split-mode"
                    checked={splitMode}
                    onCheckedChange={(v) => {
                      setSplitMode(v);
                      if (v) {
                        setSplitLines([{ amount: total.toFixed(2), method: "cash", cash_register_id: "", reference: "" }]);
                      } else {
                        setSplitLines([]);
                      }
                    }}
                  />
                </div>
              </div>
              {!splitMode && (
                <>
                  <Select value={paymentMethod} onValueChange={(v) => { setPaymentMethod(v); if (v !== "cash") setCashRegisterId(""); }} dir="rtl">
                    <SelectTrigger dir="rtl" className="text-right"><SelectValue /></SelectTrigger>
                    <SelectContent dir="rtl">
                      <SelectItem value="cash">מזומן</SelectItem>
                      <SelectItem value="credit">אשראי — כבר שולם במסוף (בלי לינק)</SelectItem>
                      <SelectItem value="credit_link">📲 שלח ללקוח לינק תשלום ב-SMS</SelectItem>
                    </SelectContent>
                  </Select>
                  {paymentMethod === "credit" && (
                    <p className="text-xs text-destructive mt-1">
                      שים לב: באפשרות זו לא נשלח לינק ללקוח — התשלום נרשם כאילו כבר בוצע. לשליחת לינק בחר "שלח ללקוח לינק תשלום ב-SMS".
                    </p>
                  )}
                  {paymentMethod === "credit_link" && (
                    <p className="text-xs text-muted-foreground mt-1">
                      הלקוח יקבל SMS עם לינק תשלום. ההזמנה תסומן כ"ממתינה לתשלום" עד שהוא ישלם.
                    </p>
                  )}
                </>
              )}
              {splitMode && (
                <div className="space-y-2 border rounded-md p-2 bg-muted/30">
                  {splitLines.map((line, idx) => {
                    const sumSoFar = splitLines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
                    return (
                      <div key={idx} className="space-y-2 border-b last:border-b-0 pb-2 last:pb-0">
                        <div className="flex gap-2 items-end">
                          <div className="flex-1">
                            <Label className="text-xs">סכום</Label>
                            <Input
                              type="number"
                              min={0}
                              step={0.01}
                              value={line.amount}
                              onChange={(e) => {
                                const next = [...splitLines];
                                next[idx] = { ...next[idx], amount: e.target.value };
                                setSplitLines(next);
                              }}
                              dir="ltr"
                              className="text-left h-9"
                            />
                          </div>
                          <div className="flex-1">
                            <Label className="text-xs">אמצעי</Label>
                            <Select
                              value={line.method}
                              onValueChange={(v) => {
                                const next = [...splitLines];
                                next[idx] = { ...next[idx], method: v as any, cash_register_id: v === "cash" ? next[idx].cash_register_id : "" };
                                setSplitLines(next);
                              }}
                              dir="rtl"
                            >
                              <SelectTrigger dir="rtl" className="text-right h-9"><SelectValue /></SelectTrigger>
                              <SelectContent dir="rtl">
                                <SelectItem value="cash">מזומן</SelectItem>
                                <SelectItem value="credit">אשראי</SelectItem>
                                <SelectItem value="bit">bit</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-9 w-9"
                            onClick={() => setSplitLines(splitLines.filter((_, i) => i !== idx))}
                            disabled={splitLines.length === 1}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                        {line.method === "cash" && (
                          <div>
                            <Label className="text-xs">קופה *</Label>
                            <Select
                              value={line.cash_register_id}
                              onValueChange={(v) => {
                                const next = [...splitLines];
                                next[idx] = { ...next[idx], cash_register_id: v };
                                setSplitLines(next);
                              }}
                              dir="rtl"
                            >
                              <SelectTrigger dir="rtl" className="text-right h-9"><SelectValue placeholder="בחר קופה..." /></SelectTrigger>
                              <SelectContent dir="rtl">
                                {cashRegisters?.filter(r => r.is_active).map((r) => (
                                  <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                        {line.method !== "cash" && (
                          <Input
                            value={line.reference}
                            onChange={(e) => {
                              const next = [...splitLines];
                              next[idx] = { ...next[idx], reference: e.target.value };
                              setSplitLines(next);
                            }}
                            placeholder="אסמכתא (אופציונלי)"
                            className="h-9 text-right"
                            dir="rtl"
                          />
                        )}
                      </div>
                    );
                  })}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => {
                      const sumSoFar = splitLines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
                      const leftover = Math.max(0, total - sumSoFar);
                      setSplitLines([...splitLines, { amount: leftover.toFixed(2), method: "cash", cash_register_id: "", reference: "" }]);
                    }}
                  >
                    <Plus className="h-4 w-4 ms-1" /> הוסף שורת תשלום
                  </Button>
                  {(() => {
                    const sumSoFar = splitLines.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0);
                    const remaining = total - sumSoFar;
                    const ok = Math.abs(remaining) < 0.01;
                    return (
                      <div className={`text-xs flex justify-between px-1 ${ok ? "text-green-600" : "text-destructive"}`}>
                        <span>סך תשלומים: ₪{sumSoFar.toFixed(2)}</span>
                        <span>{ok ? "✓ מאוזן" : `נותר: ₪${remaining.toFixed(2)}`}</span>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
            {!splitMode && paymentMethod === "cash" && (
              <div>
                <Label>קופה *</Label>
                <Select value={cashRegisterId} onValueChange={setCashRegisterId} dir="rtl">
                  <SelectTrigger dir="rtl" className="text-right"><SelectValue placeholder="בחר קופה..." /></SelectTrigger>
                  <SelectContent dir="rtl">
                    {cashRegisters?.filter(r => r.is_active).map((r) => (
                      <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Separator />
            <div>
              <Label>מחיר משלוח (אופציונלי)</Label>
              <Input
                type="number"
                min={0}
                step={0.01}
                value={shippingPrice || ""}
                onChange={(e) => setShippingPrice(Number(e.target.value))}
                placeholder="0"
                dir="ltr"
                className="text-left"
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={handleCreateOrder} disabled={createOrder.isPending} className="w-full">
              {createOrder.isPending ? "מעבד..." : "צור ושלח להזמנות"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Payment link dialog — the link can be copied and sent manually */}
      <Dialog open={!!paymentLinkInfo} onOpenChange={(v) => { if (!v) setPaymentLinkInfo(null); }}>
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle>
              {paymentLinkInfo?.smsSent ? "לינק תשלום נשלח ללקוח" : "לינק תשלום מוכן"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {paymentLinkInfo?.smsSent
                ? "ה-SMS נשלח. אפשר גם להעתיק את הקישור ולשלוח אותו ללקוח בוואטסאפ או בכל דרך אחרת."
                : `ה-SMS לא נשלח (${paymentLinkInfo?.smsError || "שגיאה"}). העתק את הקישור ושלח ללקוח ידנית.`}
            </p>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                dir="ltr"
                value={paymentLinkInfo?.url || ""}
                className="text-left text-sm"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                type="button"
                variant={linkCopied ? "secondary" : "default"}
                className="gap-2 shrink-0"
                onClick={async () => {
                  const ok = await copyText(paymentLinkInfo?.url || "");
                  if (ok) {
                    setLinkCopied(true);
                    toast.success("הקישור הועתק");
                    setTimeout(() => setLinkCopied(false), 2500);
                  } else {
                    toast.error("ההעתקה נכשלה — סמן את הקישור והעתק ידנית");
                  }
                }}
              >
                {linkCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {linkCopied ? "הועתק" : "העתק קישור"}
              </Button>
            </div>
            {paymentLinkInfo?.orderNumber && (
              <p className="text-xs text-muted-foreground">הזמנה #{paymentLinkInfo.orderNumber}</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" className="w-full" onClick={() => setPaymentLinkInfo(null)}>
              סגור
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Custom Item Dialog */}
      <Dialog open={customItemOpen} onOpenChange={setCustomItemOpen}>
        <DialogContent className="max-w-sm" dir="rtl">
          <DialogHeader>
            <DialogTitle>הוספת פריט כללי</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>מה הפריט? *</Label>
              <Input
                value={customItemName}
                onChange={(e) => setCustomItemName(e.target.value)}
                placeholder="לדוגמה: כיסוי לכרית"
                dir="rtl"
                autoFocus
              />
            </div>
            <div>
              <Label>מחיר (₪) *</Label>
              <Input
                type="number"
                min={0}
                step={0.01}
                value={customItemPrice}
                onChange={(e) => setCustomItemPrice(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addCustomItem(); }}
                placeholder="0.00"
                dir="ltr"
                className="text-left"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              פריט כללי לא משתייך למוצר ולא משפיע על המלאי, אבל יופיע ברשימת הליקוט בשם שכתבת.
            </p>
          </div>
          <DialogFooter>
            <Button onClick={addCustomItem} className="w-full">הוסף לעגלה</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default PosPage;
