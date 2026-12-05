// Israeli company number (ח.פ) / ID (ת.ז) / licensed dealer (ע.מ) validation.
// All are 9 digits with the same check digit (Luhn-style: weights 1,2,1,2…,
// two-digit products summed, total divisible by 10).

/**
 * Keep digits only (removes spaces, dashes, invisible RTL marks) and pad to 9
 * digits — an עוסק מורשה number is often the owner's ID typed without its
 * leading zero(s).
 */
export function normalizeIsraeliId(value: string | null | undefined): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 5 && digits.length < 9 ? digits.padStart(9, "0") : digits;
}

export function isValidIsraeliId(value: string | null | undefined): boolean {
  const id = normalizeIsraeliId(value);
  if (!/^\d{9}$/.test(id) || /^0+$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let n = Number(id[i]) * ((i % 2) + 1);
    if (n > 9) n -= 9;
    sum += n;
  }
  return sum % 10 === 0;
}
