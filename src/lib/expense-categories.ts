// Fixed expense categories (expenses.category). 'bank_deposit' is money moved to
// the bank — it is NOT an expense and is excluded from expense totals in reports.
export const EXPENSE_CATEGORIES = [
  { value: "shipping", label: "משלוח" },
  { value: "salary", label: "משכורת" },
  { value: "marketing", label: "שיווק" },
  { value: "bank_deposit", label: "הפקדה לבנק" },
  { value: "other", label: "אחר" },
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]["value"];

export const expenseCategoryLabel = (c?: string | null) =>
  EXPENSE_CATEGORIES.find((x) => x.value === c)?.label || "אחר";

/** Bank deposits move money, they aren't an expense. */
export const isRealExpense = (c?: string | null) => c !== "bank_deposit";
