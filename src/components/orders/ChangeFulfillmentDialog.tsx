import { useState } from "react";
import { Store, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useChangeFulfillment } from "@/hooks/useOrders";
import { buildFulfillmentUpdate, PICKUP_CITY, type FulfillmentTarget } from "@/lib/order-fulfillment";

interface Props {
  order: {
    id: string;
    total: number | string;
    shipping_cost?: number | string | null;
    shipping_city?: string | null;
    shipping_address?: string | null;
    notes?: string | null;
  };
  isPickup: boolean;
}

/** Button + dialog: switch an order between self-pickup and delivery. */
export default function ChangeFulfillmentDialog({ order, isPickup }: Props) {
  const [open, setOpen] = useState(false);
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [shipping, setShipping] = useState("");
  const change = useChangeFulfillment();

  const openDialog = () => {
    setCity(order.shipping_city && order.shipping_city !== PICKUP_CITY ? order.shipping_city : "");
    setAddress(order.shipping_address || "");
    setShipping(Number(order.shipping_cost) > 0 ? String(Number(order.shipping_cost)) : "");
    setOpen(true);
  };

  const target: FulfillmentTarget = isPickup
    ? { mode: "delivery", city, address, shippingCost: Number(shipping) || 0 }
    : { mode: "pickup" };

  let preview: { total: number } | null = null;
  try {
    preview = buildFulfillmentUpdate(order, target);
  } catch {
    preview = null; // delivery fields not filled in yet
  }

  const oldTotal = Number(order.total) || 0;

  return (
    <>
      <Button variant="outline" size="sm" className="gap-1" onClick={openDialog}>
        {isPickup ? <Truck className="h-4 w-4" /> : <Store className="h-4 w-4" />}
        {isPickup ? "שנה למשלוח" : "שנה לאיסוף עצמי"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent dir="rtl" className="max-w-md">
          <DialogHeader>
            <DialogTitle>{isPickup ? "העברה מאיסוף עצמי למשלוח" : "העברה ממשלוח לאיסוף עצמי"}</DialogTitle>
            <DialogDescription>
              {isPickup
                ? "הזן כתובת ודמי משלוח. הסכום הכולל יעודכן בהתאם."
                : "הכתובת ודמי המשלוח יוסרו מההזמנה, והסכום הכולל יירד בהתאם. שיוך שליח שעוד לא יצא יבוטל."}
            </DialogDescription>
          </DialogHeader>

          {isPickup && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>עיר</Label>
                <Input dir="rtl" value={city} onChange={(e) => setCity(e.target.value)} placeholder="לדוגמה: אום אל-פחם" />
              </div>
              <div className="space-y-1">
                <Label>כתובת</Label>
                <Input dir="rtl" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="רחוב, מספר בית" />
              </div>
              <div className="space-y-1">
                <Label>דמי משלוח (₪)</Label>
                <Input dir="ltr" type="number" min={0} inputMode="decimal" value={shipping} onChange={(e) => setShipping(e.target.value)} placeholder="0" />
              </div>
            </div>
          )}

          <div className="rounded-md bg-muted/50 p-3 text-sm flex justify-between">
            <span className="text-muted-foreground">סה״כ להזמנה</span>
            <span>
              ₪{oldTotal.toFixed(2)}
              {preview && preview.total !== oldTotal && <> ← <b>₪{preview.total.toFixed(2)}</b></>}
            </span>
          </div>

          <DialogFooter className="gap-2">
            <Button
              disabled={!preview || change.isPending}
              onClick={() =>
                change.mutate({ orderId: order.id, target }, { onSuccess: () => setOpen(false) })
              }
            >
              {change.isPending ? "שומר..." : "אישור"}
            </Button>
            <Button variant="outline" disabled={change.isPending} onClick={() => setOpen(false)}>
              ביטול
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
