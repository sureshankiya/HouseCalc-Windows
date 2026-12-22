/**
 * Values typed the way they are written on drawings: feet-inches (12'-6 1/2"), fractions (1 3/4), kips
 * (2.5k) and arithmetic ((13.2 + 17.9) / 2), read in the unit of the field.
 */

/** unit of a field, from its label: "Height (ft)", "Bearing A (in)", "P (lb)", "Roof pitch (in 12)" */
export type Unit = "ft" | "in" | "lb" | "pitch";

export function unitOf(label: unknown): Unit | undefined {
  if (typeof label !== "string") return undefined;
  if (/\(in ?\/? ?12\)/.test(label)) return "pitch";
  const u = label.match(/\((ft²|ft|in|lb|plf|psf)(?=[),])/)?.[1];
  return u === "in" ? "in" : u === "ft" || u === "ft²" ? "ft" : u ? "lb" : undefined;
}

const N = String.raw`\d+(?:\.\d+)?|\.\d+`;
const FRAC = String.raw`\d+\s*\/\s*\d+`;
const INCHES = String.raw`(?:(?:${N})[\s-]+${FRAC}|${FRAC}|${N})`;
const TOKEN = new RegExp(
  String.raw`\s*(?:(${N})\s*'\s*(?:-?\s*(${INCHES})\s*(?:"|(?![\d\s./]*')(?=\s*$|\s*[)*+])))?|(${INCHES})\s*"|(\d+)\s+(${FRAC})|(${N})(\s*k(?:ips?|lf|sf)?\b)?|([-+*/()]))`,
  "y",
);

/** 6 1/2, 6-1/2, 1/2, 6.5 */
function mixed(s: string): number {
  const f = s.match(/(?:(\d+)[\s-]+)?(\d+)\s*\/\s*(\d+)$/);
  return f ? Number(f[1] ?? 0) + Number(f[2]) / Number(f[3]) : Number(s);
}

/** the value of the text in the field's unit; undefined when it is not one */
export function parseQuantity(text: string, unit?: Unit): number | undefined {
  let s = text
    .trim()
    .replace(/[’′]/g, "'")
    .replace(/[”″]|''/g, '"')
    .replace(/×/g, "*")
    .replace(/−|–/g, "-")
    .replace(/(\d)\s*(?:ft|feet)\b\.?/gi, "$1'")
    .replace(/(\d)\s*(?:in|inch|inches)\b\.?/gi, '$1"');
  if (!s) return undefined;
  if (unit === "pitch") {
    const m = s.match(/^(\d+(?:\.\d+)?)\s*(?::|\/|in)\s*12$/);
    if (m) return Number(m[1]);
  }
  // 6-1/2 in an inch field is six and a half, as dimensioned on drawings
  if (unit === "in") s = s.replace(/(^|[^\d.'"])(\d+)-(\d+\/(?:2|4|8|16|32|64))(?!\d)/g, "$1$2 $3");

  type Tok = number | string;
  const toks: Tok[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < s.length) {
    const m = TOKEN.exec(s);
    if (!m) return undefined;
    const [, ft, ftIn, inch, whole, frac, num, k, op] = m;
    if (ft !== undefined || inch !== undefined) {
      if (!unit || unit === "pitch") return undefined;
      const feet = ft !== undefined ? Number(ft) + (ftIn ? mixed(ftIn) / 12 : 0) : mixed(inch) / 12;
      toks.push(unit === "in" ? feet * 12 : feet);
    } else if (whole !== undefined) toks.push(mixed(`${whole} ${frac}`));
    else if (num !== undefined) {
      if (k && unit !== "lb") return undefined;
      toks.push(Number(num) * (k ? 1000 : 1));
    } else toks.push(op);
  }

  let i = 0;
  const factor = (): number => {
    const t = toks[i++];
    if (typeof t === "number") return t;
    if (t === "-") return -factor();
    if (t === "+") return factor();
    if (t !== "(") return NaN;
    const v = sum();
    return toks[i++] === ")" ? v : NaN;
  };
  const product = (): number => {
    let v = factor();
    while (toks[i] === "*" || toks[i] === "/") v = toks[i++] === "*" ? v * factor() : v / factor();
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (toks[i] === "+" || toks[i] === "-") v = toks[i++] === "+" ? v + product() : v - product();
    return v;
  };
  const v = sum();
  return i === toks.length && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : undefined;
}
