import { useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { expenseCategoryLabel, isRealExpense } from "@/lib/expense-categories";
import { TrendingDown } from "lucide-react";

const sourceLabels: Record<string, string> = { credit_card: "כרטיס אשראי", cash_register: "קופה" };

interface Props {
  startDate: string;
  endDate?: string;
}

export default function ExpensesTab({ startDate, endDate }: Props) {
  const { data: expenses } = useQuery({
    queryKey: ["report-expenses", startDate, endDate],
    queryFn: async () => {
      let q = supabase
        .from("expenses")
        .select("*, cash_registers(name)")
        .gte("created_at", startDate)
        .order("created_at", { ascending: false });
      if (endDate) q = q.lte("created_at", endDate);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

  // Bank deposits aren't expenses — shown separately, excluded from totals and the chart.
  const realExpenses = useMemo(() => (expenses || []).filter((e: any) => isRealExpense(e.category)), [expenses]);
  const total = useMemo(() => realExpenses.reduce((s, e) => s + Number(e.amount), 0), [realExpenses]);
  const deposits = useMemo(
    () => (expenses || []).filter((e: any) => !isRealExpense(e.category)).reduce((s, e) => s + Number(e.amount), 0),
    [expenses],
  );
  const byCategory = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of realExpenses as any[]) map[e.category || "other"] = (map[e.category || "other"] || 0) + Number(e.amount);
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [realExpenses]);

  const byDate = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of realExpenses) {
      const date = new Date(e.created_at).toLocaleDateString("he-IL");
      map[date] = (map[date] || 0) + Number(e.amount);
    }
    return Object.entries(map).map(([date, amount]) => ({ date, amount }));
  }, [realExpenses]);

  return (
    <div className="space-y-6" dir="rtl">
      <Card>
        <CardContent className="p-4 flex items-center justify-between">
          <p className="text-2xl font-bold text-red-500">₪{total.toFixed(0)}</p>
          <div className="flex items-center gap-2">
            <TrendingDown className="h-5 w-5 text-red-500" />
            <span className="text-muted-foreground">סה״כ הוצאות בתקופה</span>
          </div>
        </CardContent>
        <CardContent className="px-4 pb-4 pt-0 flex flex-wrap gap-2 text-sm">
          {byCategory.map(([cat, amount]) => (
            <Badge key={cat} variant="secondary">{expenseCategoryLabel(cat)}: ₪{amount.toFixed(0)}</Badge>
          ))}
          {deposits > 0 && (
            <Badge variant="outline">הפקדות לבנק (לא נספרות כהוצאה): ₪{deposits.toFixed(0)}</Badge>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>הוצאות לפי תאריך</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={byDate}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="date" fontSize={12} />
              <YAxis orientation="right" />
              <Tooltip formatter={(v) => [`₪${v}`, "הוצאות"]} />
              <Bar dataKey="amount" fill="hsl(var(--destructive))" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>רשימת הוצאות</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>תאריך</TableHead>
                <TableHead>תיאור</TableHead>
                <TableHead>קטגוריה</TableHead>
                <TableHead>מקור תשלום</TableHead>
                <TableHead>קופה</TableHead>
                <TableHead>סכום</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!(expenses?.length) ? (
                <TableRow><TableCell colSpan={6} className="text-center py-4 text-muted-foreground">אין הוצאות</TableCell></TableRow>
              ) : expenses.map((e: any) => (
                <TableRow key={e.id}>
                  <TableCell className="text-xs">{new Date(e.created_at).toLocaleDateString("he-IL")}</TableCell>
                  <TableCell className="font-medium">{e.description}</TableCell>
                  <TableCell><Badge variant={isRealExpense(e.category) ? "secondary" : "outline"}>{expenseCategoryLabel(e.category)}</Badge></TableCell>
                  <TableCell><Badge variant="outline">{sourceLabels[e.payment_source] || e.payment_source}</Badge></TableCell>
                  <TableCell>{e.cash_registers?.name || "—"}</TableCell>
                  <TableCell className="font-medium text-red-500">₪{Number(e.amount).toFixed(0)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
