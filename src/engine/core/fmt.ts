/** Number and dimension formatting used by every calculation sheet. */

// one formatter per number of decimals: toLocaleString makes a new one at every call, 20 times slower
const FORMATS = new Map<number, Intl.NumberFormat>();
const format = (d: number) => {
  let f = FORMATS.get(d);
  if (!f) FORMATS.set(d, (f = new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })));
  return f;
};

export function fmt(v: number, d = 2): string {
  if (!Number.isFinite(v)) return "—";
  // no "-0.000"
  const n = Number(v.toFixed(d)) === 0 ? 0 : v;
  return format(d).format(n);
}

/** Nearest 1/16 in. as a mixed fraction, e.g. 11.875 → 11-7/8. */
export function fmtInFraction(inches: number, denom = 16): string {
  if (!Number.isFinite(inches)) return "—";
  const sign = inches < 0 ? "-" : "";
  const total = Math.round(Math.abs(inches) * denom);
  const whole = Math.floor(total / denom);
  let num = total % denom;
  let den = denom;
  while (num && num % 2 === 0 && den % 2 === 0) {
    num /= 2;
    den /= 2;
  }
  if (!num) return `${sign}${whole}`;
  return whole ? `${sign}${whole}-${num}/${den}` : `${sign}${num}/${den}`;
}

/** Feet to feet-inches text, e.g. 12.5 → 12′-6″. */
export function fmtFtIn(ft: number): string {
  if (!Number.isFinite(ft)) return "—";
  const sign = ft < 0 ? "-" : "";
  let f = Math.floor(Math.abs(ft));
  let inch = (Math.abs(ft) - f) * 12;
  if (inch > 11.97) {
    f += 1;
    inch = 0;
  }
  return `${sign}${f}′-${fmtInFraction(inch)}″`;
}
