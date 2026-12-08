/**
 * The price a choice shows after its label (spec 1.204): « – CHF 15.–» for a whole amount, « – CHF 12.50» otherwise.
 * '' when the item has no price (absent, zero or not a number), so a free item shows no suffix.
 */
export function choicePriceSuffix(price: number | undefined, currency?: string): string {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return '';
  const unit = currency && currency.trim() !== '' ? currency.trim() : 'CHF';
  const amount = Number.isInteger(price) ? `${price}.–` : price.toFixed(2);
  return ` – ${unit} ${amount}`;
}
