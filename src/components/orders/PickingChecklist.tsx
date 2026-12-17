import { useState } from "react";
import { CheckCircle2, Circle, Loader2, Package, Pencil, User } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePickingItems, useRenameGeneralItem, useTogglePickedItem } from "@/hooks/usePickingItems";
import { useUserNames } from "@/hooks/useUserNames";

const pickingLabels: Record<string, string> = {
  not_started: "טרם החל",
  in_progress: "בתהליך",
  completed: "הושלם",
};

const pickingColors: Record<string, string> = {
  not_started: "bg-muted text-muted-foreground",
  in_progress: "bg-yellow-100 text-yellow-800",
  completed: "bg-green-100 text-green-800",
};

interface PickingChecklistProps {
  orderId: string;
  pickingStatus: string | null;
}

const PickingChecklist = ({ orderId, pickingStatus }: PickingChecklistProps) => {
  const { data: items, isLoading } = usePickingItems(orderId);
  const togglePicked = useTogglePickedItem();
  const renameGeneral = useRenameGeneralItem();
  const [editing, setEditing] = useState<{ orderItemId: string; value: string } | null>(null);
  const { nameOf } = useUserNames();

  const saveName = () => {
    if (!editing) return;
    renameGeneral.mutate(
      { orderItemId: editing.orderItemId, name: editing.value, orderId },
      { onSuccess: () => setEditing(null) },
    );
  };
  const status = pickingStatus || "not_started";

  if (isLoading) {
    return (
      <Card>
        <CardContent className="py-8 text-center">
          <Loader2 className="h-5 w-5 animate-spin mx-auto text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  if (!items || items.length === 0) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center justify-between text-lg">
            <div className="flex items-center gap-2">
              <Package className="h-5 w-5" />
              ליקוט
            </div>
            <Badge className={`${pickingColors[status]} border-0 text-xs`}>
              {pickingLabels[status] || status}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            לא נמצאו עדיין שורות ליקוט להזמנה הזו.
          </div>
        </CardContent>
      </Card>
    );
  }

  const pickedCount = items.filter((i) => i.picked).length;

  const groupedByOrderItem = items.reduce((acc: Record<string, any[]>, item: any) => {
    const key = item.order_item_id;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});

  const handleToggleBundleGroup = (group: any[]) => {
    const allPicked = group.every((item: any) => item.picked);
    const newPicked = !allPicked;
    group.forEach((item: any) => {
      if (item.picked !== newPicked) {
        togglePicked.mutate({
          pickingItemId: item.id,
          picked: newPicked,
          orderId,
        });
      }
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between text-lg">
          <div className="flex items-center gap-2">
            <Package className="h-5 w-5" />
            ליקוט
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-normal text-muted-foreground">
              {pickedCount}/{items.length}
            </span>
            <Badge className={`${pickingColors[status]} border-0 text-xs`}>
              {pickingLabels[status] || status}
            </Badge>
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {Object.values(groupedByOrderItem).map((group: any[], groupIndex) => {
            const first = group[0];
            // A group is a bundle only when the order line is a bundle line:
            // it has a bundle_variation_id, or its picking rows point to other
            // variations than the line itself. Plain lines with quantity > 1
            // simply produce one row per unit — they are NOT bundles.
            const orderLine = first?.order_items;
            const isBundle =
              group.length > 1 &&
              (Boolean(orderLine?.bundle_variation_id) ||
                group.some((row: any) => row.variation_id !== orderLine?.variation_id));
            const orderItemVar = first?.order_items?.product_variations;
            const parentProductName = isBundle
              ? (orderItemVar?.products?.name_ar || orderItemVar?.products?.name || "מארז")
              : (first?.product_variations?.products?.name_ar || first?.product_variations?.products?.name || "—");
            const parentSku = isBundle
              ? (orderItemVar?.products?.sku || orderItemVar?.sku || null)
              : null;

            const allGroupPicked = group.every((item: any) => item.picked);
            const someGroupPicked = group.some((item: any) => item.picked);

            return (
              <div key={`${first.order_item_id}-${groupIndex}`} className="space-y-2">
                {isBundle && (
                  <label
                    className={`flex items-center justify-between rounded-lg border border-dashed px-3 py-2 text-sm cursor-pointer transition-colors ${
                      allGroupPicked
                        ? "bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-800"
                        : "bg-muted/30"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={allGroupPicked}
                        disabled={togglePicked.isPending}
                        onCheckedChange={() => handleToggleBundleGroup(group)}
                        className={someGroupPicked && !allGroupPicked ? "opacity-60" : ""}
                      />
                      <span className="font-medium">מארז</span>
                      {parentSku && (
                        <span className="font-mono text-xs text-muted-foreground">{parentSku}</span>
                      )}
                    </div>
                    <span className="text-muted-foreground">{parentProductName}</span>
                  </label>
                )}

                <div className="space-y-2">
                  {group.map((item: any, unitIndex: number) => {
                    const variation = item.product_variations;
                    const isGeneral = !item.variation_id;
                    const productName = isGeneral
                      ? `פריט כללי: ${item.order_items?.custom_name || "ללא שם"}`
                      : variation?.products?.name_ar || variation?.products?.name || "—";
                    const variationName = variation?.name_ar || variation?.name || "";
                    const variationSku = variation?.sku || variation?.products?.sku || null;
                    const imageUrl = variation?.products?.image_url || null;

                    const canEditName = isGeneral && unitIndex === 0;
                    const isEditingThis = canEditName && editing?.orderItemId === item.order_item_id;

                    return (
                      <div key={item.id} className="space-y-2">
                      <label
                        className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                          item.picked
                            ? "bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-800"
                            : "bg-card border-border hover:bg-accent/50"
                        } ${isBundle ? "mr-4" : ""}`}
                      >
                        <Checkbox
                          checked={item.picked}
                          disabled={togglePicked.isPending}
                          onCheckedChange={(checked) =>
                            togglePicked.mutate({
                              pickingItemId: item.id,
                              picked: !!checked,
                              orderId,
                            })
                          }
                        />

                        {imageUrl ? (
                          <img src={imageUrl} alt={productName} className="h-10 w-10 rounded object-cover shrink-0" />
                        ) : (
                          <div className="h-10 w-10 rounded bg-muted flex items-center justify-center shrink-0">
                            <Package className="h-4 w-4 text-muted-foreground" />
                          </div>
                        )}

                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm flex items-center gap-2">
                            <span>{productName}</span>
                            {canEditName && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                title="כתוב / תקן מה הפריט"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setEditing({ orderItemId: item.order_item_id, value: item.order_items?.custom_name || "" });
                                }}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {Number(item.quantity) > 1 && (
                              <Badge variant="secondary" className="text-[11px] px-1.5 py-0">
                                ×{item.quantity}
                              </Badge>
                            )}
                            {!isBundle && group.length > 1 && (
                              <Badge variant="outline" className="text-[11px] px-1.5 py-0">
                                יחידה {unitIndex + 1} מתוך {group.length}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            {variationName && !["ברירת מחדל", "default"].includes(variationName.toLowerCase()) && (
                              <span>{variationName}</span>
                            )}
                            {variationSku && (
                              <span className="font-mono">{variationSku}</span>
                            )}
                          </div>
                          {item.picked && item.picked_by && (
                            <div className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5">
                              <User className="h-3 w-3" />
                              <span>ליקט: <span className="font-medium text-foreground">{nameOf(item.picked_by)}</span></span>
                              {item.picked_at && (
                                <span>· {new Date(item.picked_at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}</span>
                              )}
                            </div>
                          )}
                        </div>

                        {item.picked ? (
                          <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                        ) : (
                          <Circle className="h-4 w-4 text-muted-foreground shrink-0" />
                        )}
                      </label>
                      {isEditingThis && (
                        <div className={`flex items-center gap-2 ${isBundle ? "mr-4" : ""}`}>
                          <Input
                            dir="rtl"
                            autoFocus
                            value={editing!.value}
                            placeholder="מה הפריט? לדוגמה: כיסוי לכרית"
                            onChange={(e) => setEditing({ ...editing!, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") saveName();
                              if (e.key === "Escape") setEditing(null);
                            }}
                          />
                          <Button size="sm" disabled={renameGeneral.isPending || !editing!.value.trim()} onClick={saveName}>
                            {renameGeneral.isPending ? "שומר..." : "שמור"}
                          </Button>
                          <Button size="sm" variant="outline" disabled={renameGeneral.isPending} onClick={() => setEditing(null)}>
                            ביטול
                          </Button>
                        </div>
                      )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
};

export default PickingChecklist;
