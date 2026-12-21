import { useParams, useSearchParams } from "react-router-dom";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLanguage } from "@/hooks/useLanguage";
import { useSiteSection } from "@/hooks/useSiteContent";
import { Package, MapPin, Calendar, CreditCard, Loader2, AlertCircle, CheckCircle, Clock, Truck, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { resizedImage } from "@/lib/image";

const statusConfig: Record<string, { label: string; labelHe: string; icon: React.ElementType; color: string }> = {
  pending: { label: "بانتظار التأكيد", labelHe: "ממתינה לאישור", icon: Clock, color: "bg-amber-100 text-amber-800 border-amber-200" },
  pending_payment: { label: "بانتظار الدفع", labelHe: "ממתינה לתשלום", icon: Clock, color: "bg-amber-100 text-amber-800 border-amber-200" },
  processing: { label: "قيد المعالجة", labelHe: "בטיפול", icon: Package, color: "bg-blue-100 text-blue-800 border-blue-200" },
  picking: { label: "قيد التجهيز", labelHe: "בליקוט", icon: Package, color: "bg-blue-100 text-blue-800 border-blue-200" },
  shipping: { label: "في الطريق", labelHe: "במשלוח", icon: Truck, color: "bg-purple-100 text-purple-800 border-purple-200" },
  delivered: { label: "تم التسليم", labelHe: "נמסרה", icon: CheckCircle, color: "bg-teal-100 text-teal-800 border-teal-200" },
  completed: { label: "تم التسليم", labelHe: "הושלמה", icon: CheckCircle, color: "bg-green-100 text-green-800 border-green-200" },
  cancelled: { label: "ملغي", labelHe: "בוטלה", icon: AlertCircle, color: "bg-red-100 text-red-800 border-red-200" },
};

// Public order summary page.
//
// Authentication for this page works in one of two ways:
//   1. The URL contains ?t=<access_token> — the token from the SMS link
//      proves the visitor came from a message we sent to the customer.
//   2. The visitor enters the last 4 digits of the order's phone number
//      (sessionStorage-cached for the same browser session).
//
// All access checks happen server-side in the `order-summary` edge function.
// The page never touches the `orders` table directly, so order numbers can't
// be enumerated.

export default function WebOrderSummary() {
  const { orderNumber } = useParams();
  const [searchParams] = useSearchParams();
  const { t, lang } = useLanguage();
  const { data: shippingSettingsRow } = useSiteSection("settings", "shipping_methods");

  const tokenFromUrl = searchParams.get("t") || "";
  const sessionKey = `order_phone_${orderNumber}`;
  const [phoneLast4, setPhoneLast4] = useState<string>(() =>
    typeof window !== "undefined" ? sessionStorage.getItem(sessionKey) || "" : "",
  );
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [showOptionalPay, setShowOptionalPay] = useState(false);

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["order-summary", orderNumber, tokenFromUrl, phoneLast4],
    enabled: !!orderNumber,
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams({ order_number: String(orderNumber) });
      if (tokenFromUrl) params.set("token", tokenFromUrl);
      if (phoneLast4) params.set("phone_last4", phoneLast4);

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/order-summary?${params.toString()}`,
        {
          headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(json?.error || "Failed");
        err.status = res.status;
        err.requiresPhone = !!json?.requires_phone;
        throw err;
      }
      return json;
    },
  });

  const handlePhoneSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPhoneError(null);
    const cleaned = phoneInput.replace(/\D/g, "");
    if (cleaned.length !== 4) {
      setPhoneError(t("أدخل آخر 4 أرقام من رقم الهاتف", "הזן 4 ספרות אחרונות של הטלפון"));
      return;
    }
    sessionStorage.setItem(sessionKey, cleaned);
    setPhoneLast4(cleaned);
    setTimeout(() => refetch(), 0);
  };

  if (isLoading) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <Loader2 className="h-12 w-12 text-primary mx-auto mb-4 animate-spin" />
        <p className="text-muted-foreground">{t("جاري التحميل...", "טוען...")}</p>
      </div>
    );
  }

  // Auth required — show phone verification form
  const needsPhone = error && ((error as any).status === 401 || (error as any).requiresPhone);
  if (needsPhone) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 animate-fade-in" dir="rtl">
        <div className="bg-card border border-border rounded-xl p-6 text-center">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-primary/10 mb-4">
            <Lock className="h-7 w-7 text-primary" />
          </div>
          <h1 className="text-xl font-bold mb-2">
            {t("التحقق من الطلب", "אימות הזמנה")} #{orderNumber}
          </h1>
          <p className="text-sm text-muted-foreground mb-5">
            {t(
              "للحفاظ على خصوصيتك، أدخل آخر 4 أرقام من رقم الهاتف المستخدم في الطلب.",
              "לשמירה על פרטיות, הזן 4 ספרות אחרונות של מספר הטלפון בהזמנה.",
            )}
          </p>
          <form onSubmit={handlePhoneSubmit} className="space-y-3">
            <Input
              type="tel"
              inputMode="numeric"
              maxLength={4}
              placeholder="••••"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
              className="text-center text-xl tracking-widest"
              autoFocus
            />
            {phoneError && <p className="text-sm text-destructive">{phoneError}</p>}
            <Button type="submit" className="w-full" disabled={isFetching}>
              {isFetching && <Loader2 className="h-4 w-4 ms-2 animate-spin" />}
              {t("تحقق", "אמת")}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  if (error || !data?.order) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <AlertCircle className="h-16 w-16 text-destructive mx-auto mb-4" />
        <h1 className="text-2xl font-bold mb-2">{t("الطلب غير موجود", "ההזמנה לא נמצאה")}</h1>
        <p className="text-muted-foreground">{t("تأكد من رقم الطلب", "בדוק את מספר ההזמנה")}</p>
      </div>
    );
  }

  const { order } = data;
  // Show product names in the language the page is viewed in (the edge
  // function returns both Hebrew and Arabic names; older responses only `name`).
  const items = (data.items || []).map((it: any) => ({
    ...it,
    name: (lang === "he" ? it.nameHe || it.nameAr : it.nameAr || it.nameHe) || it.name,
    variationName:
      (lang === "he" ? it.variationNameHe || it.variationNameAr : it.variationNameAr || it.variationNameHe) ||
      it.variationName,
  }));
  const statusInfo = statusConfig[order.status] || statusConfig.pending;
  const StatusIcon = statusInfo.icon;
  const createdDate = new Date(order.created_at);

  // Self-pickup detection (same rule as the CRM order detail page).
  const shippingSettings = (shippingSettingsRow?.content || {}) as any;
  const pickupLabel = t(shippingSettings.pickup_label || "استلام ذاتي", shippingSettings.pickup_label_he || "איסוף עצמי");
  const pickupNote = t(
    shippingSettings.pickup_note || "بتنسيق مسبق من مخازننا في زيمر",
    shippingSettings.pickup_note_he || "בתיאום מראש ממחסננו בזמר",
  );
  const isPickup =
    order.shipping_city === "איסוף עצמי" ||
    (order.notes || "").startsWith("🏪 איסוף עצמי") ||
    (!order.shipping_address && Number(order.shipping_cost || 0) === 0);

  const totalSavings = (items || []).reduce(
    (sum: number, it: any) =>
      it.compareAtPrice && !it.isGift ? sum + (Number(it.compareAtPrice) - Number(it.unitPrice)) * Number(it.quantity || 1) : sum,
    0,
  );

  return (
    <div className="max-w-2xl mx-auto px-4 py-8 animate-fade-in" dir="rtl">
      {/* Header */}
      <div className="text-center mb-8">
        <div className={`inline-flex items-center gap-2 px-4 py-2 rounded-full border text-sm font-medium mb-4 ${statusInfo.color}`}>
          <StatusIcon className="h-4 w-4" />
          {lang === "he" ? statusInfo.labelHe : statusInfo.label}
        </div>
        <h1 className="text-3xl font-bold text-foreground mb-1">
          {t("طلب رقم", "הזמנה מס׳")} #{order.order_number}
        </h1>
        <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-sm">
          <Calendar className="h-4 w-4" />
          {createdDate.toLocaleDateString(lang === "he" ? "he-IL" : "ar-EG", {
            year: "numeric", month: "long", day: "numeric",
          })}
        </p>
      </div>

      {/* Customer & Shipping Info */}
      <div className="bg-card border border-border rounded-xl p-5 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {order.customer_name && (
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">{t("الاسم", "שם")}</p>
              <p className="font-medium">{order.customer_name}</p>
            </div>
          )}
          {order.payment_method && (
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">{t("طريقة الدفع", "אמצעי תשלום")}</p>
              <p className="font-medium flex items-center gap-1.5">
                <CreditCard className="h-4 w-4 text-muted-foreground" />
                {order.payment_method === "cash" ? t("نقدي", "מזומן") :
                 order.payment_method === "credit" ? t("بطاقة ائتمان", "אשראי") :
                 order.payment_method === "bit" ? "Bit" : order.payment_method}
              </p>
            </div>
          )}
          {isPickup ? (
            <div className="sm:col-span-2">
              <p className="text-xs text-muted-foreground mb-0.5">{t("طريقة الاستلام", "אופן קבלה")}</p>
              <p className="font-medium flex items-start gap-1.5">
                <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                {pickupLabel}
              </p>
              {pickupNote && (
                <p className="text-xs text-muted-foreground mt-1 ps-6">{pickupNote}</p>
              )}
            </div>
          ) : (order.shipping_address || order.shipping_city) && (
            <div className="sm:col-span-2">
              <p className="text-xs text-muted-foreground mb-0.5">{t("عنوان التوصيل", "כתובת משלוח")}</p>
              <p className="font-medium flex items-start gap-1.5">
                <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                {[order.shipping_address, order.shipping_city].filter(Boolean).join(", ")}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Items */}
      <div className="bg-card border border-border rounded-xl overflow-hidden mb-4">
        <div className="p-4 border-b border-border">
          <h2 className="font-bold flex items-center gap-2">
            <Package className="h-5 w-5 text-primary" />
            {t("تفاصيل الطلب", "פריטי ההזמנה")}
          </h2>
        </div>
        <div className="divide-y divide-border">
          {items?.map((item: any, i: number) => (
            <div key={i} className="p-4 flex gap-3 items-center">
              {item.imageUrl ? (
                <img src={resizedImage(item.imageUrl, 160)} alt={item.name} className="w-14 h-14 rounded-lg object-cover border border-border shrink-0" />
              ) : (
                <div className="w-14 h-14 rounded-lg bg-muted border border-border flex items-center justify-center shrink-0">
                  <Package className="h-6 w-6 text-muted-foreground" />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{item.name || t("منتج", "מוצר")}</p>
                {item.variationName && item.variationName !== "ברירת מחדל" && item.variationName !== "Default" && (
                  <p className="text-xs text-muted-foreground">{item.variationName}</p>
                )}
                <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5 flex-wrap">
                  {item.isGift ? (
                    <span className="text-[10px] font-bold text-primary bg-primary/10 rounded px-1.5 py-0.5">
                      🎁 {t("هدية", "מתנה")}
                    </span>
                  ) : (
                  <span>
                    {item.quantity} × ₪{Number(item.unitPrice).toFixed(2)}
                  </span>
                  )}
                  {!item.isGift && item.compareAtPrice && (
                    <>
                      <span className="line-through opacity-70">₪{Number(item.compareAtPrice).toFixed(2)}</span>
                      <span className="text-[10px] font-bold text-green-700 bg-green-100 rounded px-1.5 py-0.5">
                        {t("خصم", "הנחה")} ₪
                        {((Number(item.compareAtPrice) - Number(item.unitPrice)) * Number(item.quantity || 1)).toFixed(0)}
                      </span>
                    </>
                  )}
                </p>
              </div>
              <span className="font-bold text-sm shrink-0">{item.isGift ? t("هدية", "מתנה") : `₪${Number(item.totalPrice).toFixed(2)}`}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Totals */}
      <div className="bg-card border border-border rounded-xl p-5">
        {(() => {
          const subtotal = (items || []).reduce((sum: number, it: any) => sum + Number(it.totalPrice || 0), 0);
          const shipping = Number(order.shipping_cost || 0);
          const discount = Number(order.discount_amount || 0);
          const total = Number(order.total || 0);
          const paid = Number(order.total_paid || 0);
          const isSplit = order.payment_method === "split";
          const digitalDue = isSplit ? Number(order.digital_payment_amount || 0) : total;
          const onlineRemaining = Math.max(0, digitalDue - paid);
          const cashOnDelivery = isSplit ? Math.max(0, total - digitalDue) : Math.max(0, total - paid - onlineRemaining);
          return (
            <>
              <div className="flex justify-between text-sm mb-2">
                <span className="text-muted-foreground">{t("المجموع الفرعي", "סכום ביניים")}</span>
                <span>₪{subtotal.toFixed(2)}</span>
              </div>
              {totalSavings > 0 && (
                <div className="flex justify-between text-sm mb-2">
                  <span className="text-muted-foreground">{t("وفّرت", "חסכת")}</span>
                  <span className="text-green-600 font-medium">-₪{totalSavings.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm mb-2">
                <span className="text-muted-foreground">
                  {isPickup ? pickupLabel : t("الشحن", "משלוח")}
                </span>
                <span>{shipping > 0 ? `₪${shipping.toFixed(2)}` : t("مجاني", "חינם")}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-sm mb-2">
                  <span className="text-muted-foreground">{t("خصم", "הנחה")}</span>
                  <span className="text-green-600">-₪{discount.toFixed(2)}</span>
                </div>
              )}
              <Separator className="my-2" />
              <div className="flex justify-between items-center">
                <span className="font-bold text-lg">{t("المجموع", "סה״כ")}</span>
                <span className="font-bold text-xl text-primary">₪{Number(order.total).toFixed(2)}</span>
              </div>
              {paid > 0 && (
                <>
                  <div className="flex justify-between text-sm mt-2">
                    <span className="text-green-700">{t("المدفوع", "שולם")}</span>
                    <span className="text-green-700 font-medium">₪{paid.toFixed(2)}</span>
                  </div>
                </>
              )}
              {onlineRemaining > 0 && order.payment_method !== "cash" && order.payment_method !== "bit" && (
                <div className="flex justify-between text-sm mt-2 font-bold">
                  <span className="text-primary">{t("للدفع الآن (بطاقة ائتمان)", "לתשלום עכשיו (אשראי)")}</span>
                  <span className="text-primary">₪{onlineRemaining.toFixed(2)}</span>
                </div>
              )}
              {cashOnDelivery > 0 && (
                <div className="flex justify-between text-sm mt-1">
                  <span className="text-muted-foreground">{t("يُدفع نقدًا عند الاستلام", "מזומן במסירה")}</span>
                  <span>₪{cashOnDelivery.toFixed(2)}</span>
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* Pay-now CTA — only when the order is not yet paid and still open */}
      {(() => {
        const isClosed = order.status === "completed" || order.status === "cancelled";
        const total = Number(order.total || 0);
        const paid = Number(order.total_paid || 0);
        const isSplit = order.payment_method === "split";
        const digitalDue = isSplit ? Number(order.digital_payment_amount || 0) : total;
        const onlineRemaining = Math.max(0, digitalDue - paid);
        const isPaid = !!order.hyp_transaction_id || onlineRemaining <= 0;
        if (isClosed || isPaid) return null;
        const isCashLike = order.payment_method === "cash" || order.payment_method === "bit";
        if (isCashLike) {
          if (!showOptionalPay) {
            return (
              <div className="text-center mt-4">
                <button
                  type="button"
                  onClick={() => setShowOptionalPay(true)}
                  className="text-sm text-primary underline-offset-4 hover:underline"
                >
                  {t(
                    "تفضّل الدفع ببطاقة الائتمان بدلًا من النقد؟ اضغط هنا",
                    "מעדיפים לשלם בכרטיס אשראי במקום מזומן? לחצו כאן"
                  )}
                </button>
              </div>
            );
          }
        }
        return (
          <div className="bg-card border border-primary/30 rounded-xl p-5 mt-4 text-center">
            <p className="font-bold mb-1">{t("ادفع طلبك ببطاقة الائتمان", "תשלום ההזמנה בכרטיס אשראי")}</p>
            <p className="text-xs text-muted-foreground mb-3">
              {t("ستتم إعادة توجيهك إلى صفحة دفع آمنة.", "תועבר/י לדף תשלום מאובטח.")}
            </p>
            <Button asChild size="lg" className="w-full sm:w-auto">
              <a href={`/pay/${order.order_number}`}>
                <CreditCard className="h-4 w-4 ms-2" />
                {t(`ادفع ₪${onlineRemaining.toFixed(2)}`, `שלם ₪${onlineRemaining.toFixed(2)}`)}
              </a>
            </Button>
          </div>
        );
      })()}

      {/* Notes */}
      {order.notes && (
        <div className="bg-muted/50 border border-border rounded-xl p-4 mt-4">
          <p className="text-xs text-muted-foreground mb-1">{t("ملاحظات", "הערות")}</p>
          <p className="text-sm">{order.notes}</p>
        </div>
      )}
    </div>
  );
}
