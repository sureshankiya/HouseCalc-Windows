/**
 * Typesetting of the calculation expressions: "M / S_x" as a stacked fraction, "√(…)" with its bar,
 * "F_b" with a subscript, single-letter variables in italic, in a serif face. Works on the node trees the
 * sheets already build, so every sheet gets it from the TR primitive.
 *
 * A slash is stacked only when what it divides is unambiguous. Anything else ("a / b c", "live / total",
 * unit pairs) prints exactly as the engine wrote it: typesetting must never change the meaning.
 */

import React from "react";

export const MATH_FONT = '"Times New Roman", "Liberation Serif", Times, serif';

/** one character, or one element (sub, sup, bold value, …) */
type Atom = string | React.ReactElement;
type Item = { atoms: Atom[]; frac?: boolean };

const SUBSCRIPT = /([A-Za-zφΩλψΔδθσγεταβμρℓ]'?)_([A-Za-z0-9,Δθ⊥]+)/g;

/** text → atoms, "F_y" → F + <sub>y</sub> */
function textAtoms(s: string): Atom[] {
  const out: Atom[] = [];
  let last = 0;
  for (const m of s.matchAll(SUBSCRIPT)) {
    out.push(...s.slice(last, m.index), ...m[1], <sub>{m[2]}</sub>);
    last = m.index + m[0].length;
  }
  out.push(...s.slice(last));
  return out;
}

/** plain wrappers are opened, every other element stays whole */
function flatten(n: React.ReactNode, out: Atom[] = []): Atom[] {
  if (n === null || n === undefined || typeof n === "boolean") return out;
  if (typeof n === "string" || typeof n === "number") out.push(...textAtoms(String(n)));
  else if (Array.isArray(n)) n.forEach((x) => flatten(x, out));
  else if (React.isValidElement(n)) {
    const el = n as React.ReactElement<{ children?: React.ReactNode }>;
    const open = el.type === React.Fragment || (el.type === "span" && Object.keys(el.props).join() === "children");
    if (open) flatten(el.props.children, out);
    else out.push(el);
  }
  return out;
}

const plain = (n: React.ReactNode): string => {
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(plain).join("");
  if (React.isValidElement(n)) return plain((n.props as { children?: React.ReactNode }).children);
  return "";
};
const textOf = (a: Atom[]) => a.map(plain).join("");
/** the text without its subscripts and superscripts */
const bareText = (a: Atom[]) =>
  a.map((x) => (typeof x === "string" ? x : x.type === "sub" || x.type === "sup" ? "" : plain(x))).join("");

const UNIT =
  /^(?:in|ft|lb|lbs|kip|kips|psi|ksi|psf|pcf|plf|klf|lb-ft|lb-in|kip-ft|kip-in|k-ft|k-in|deg|°)[²³⁴]?[.,;]?$/;
const DELIM = /^(?:[=≤≥<>+−–—→±≈;,|·]|-|or|and|with|for|where|at|to|from|of|per|if|by)$/;
const FUNC = /^(?:max|min|sin|cos|tan|sqrt|ln|log|exp)\b/;
/** a word: prose, not a symbol, a unit or a function */
const isWord = (it: Item) => {
  const t = bareText(it.atoms).replace(/^[([]+|[)\],;:.]+$/g, "");
  return /[A-Za-z]{3,}/.test(t) && !UNIT.test(t) && !FUNC.test(t) && !/[()√]/.test(t);
};

/** split on spaces outside brackets; undefined when the brackets do not balance */
function itemsOf(atoms: Atom[]): Item[] | undefined {
  const out: Item[] = [];
  let cur: Atom[] = [];
  let depth = 0;
  for (const a of atoms) {
    if (a === "(" || a === "[") depth++;
    if (a === ")" || a === "]") depth--;
    if (depth < 0) return undefined;
    if (depth === 0 && typeof a === "string" && /\s/.test(a) && a !== "\u00a0") {
      if (cur.length) out.push({ atoms: cur });
      cur = [];
    } else cur.push(a);
  }
  if (cur.length) out.push({ atoms: cur });
  return depth === 0 ? out : undefined;
}

const numeric = (its: Item[]) =>
  its.every((i) => /^[-−]?[\d,.]+%?$/.test(textOf(i.atoms)) || UNIT.test(textOf(i.atoms)));

const join = (its: Item[]): Atom[] => its.flatMap((i, k) => (k ? [" ", ...i.atoms] : i.atoms));

/** "(a + b)" → "a + b" when one pair of brackets wraps the whole side of the fraction */
function unwrap(atoms: Atom[]): Atom[] {
  if (atoms[0] !== "(" || atoms[atoms.length - 1] !== ")") return atoms;
  let d = 0;
  for (let i = 0; i < atoms.length; i++) {
    if (atoms[i] === "(") d++;
    if (atoms[i] === ")") d--;
    if (d === 0 && i < atoms.length - 1) return atoms;
  }
  return atoms.slice(1, -1);
}

const h = React.createElement;

function Frac({ num, den }: { num: Atom[]; den: Atom[] }) {
  const cell = "block px-[3px] leading-[1.15]";
  return (
    <span
      data-frac=""
      className="mx-[2px] inline-block whitespace-nowrap text-center align-middle text-[0.92em]"
      role="math"
      aria-label={`${textOf(num)} divided by ${textOf(den)}`}
    >
      {h("span", { className: `${cell} pb-px` }, ...typeset(unwrap(num)))}
      {h("span", { className: `${cell} border-t border-black pt-px` }, ...typeset(unwrap(den)))}
    </span>
  );
}

/** stack every unambiguous " / " of one bracket level */
function stackFractions(items: Item[]): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (textOf(it.atoms) !== "/" || !out.length || i + 1 >= items.length) {
      out.push(it);
      continue;
    }
    // numerator: back to the last operator; a fraction already stacked is its own factor of the product
    let s = out.length;
    while (s > 0 && !DELIM.test(textOf(out[s - 1].atoms)) && !/[;:,]$/.test(textOf(out[s - 1].atoms))) {
      if (out[s - 1].frac && s < out.length) break;
      s--;
    }
    if (s < out.length && textOf(out[s].atoms) === "×") s++;
    const num = out.slice(s);
    const den = [items[i + 1]];
    let next = i + 2;
    if (items[next] && UNIT.test(textOf(items[next].atoms))) den.push(items[next++]);
    const after = items[next] && textOf(items[next].atoms);
    const last = den[den.length - 1].atoms;
    // punctuation after the denominator stays outside the fraction
    const tail: Atom[] = [];
    while (last.length > 1 && typeof last[last.length - 1] === "string" && /[;,]/.test(last[last.length - 1] as string))
      tail.unshift(last.pop()!);
    const closed = tail.length > 0 || after === undefined || DELIM.test(after) || /^[×/(]/.test(after);
    // two bare numbers with no "=" after them are a pair of values ("0.43 / 0.49"), not a quotient
    const pair = numeric(num) && numeric(den) && after !== "=" && after !== "≤";
    // "φ = 1.00 / Ω = 1.50" is two factors, not a quotient
    const factors = numeric(num) && /[A-Za-zΩφ]/.test(textOf(den[0].atoms)) && after === "=";
    const ok =
      num.length > 0 &&
      closed &&
      !pair &&
      !factors &&
      !num.some(isWord) &&
      !den.some(isWord) &&
      textOf(join(num)).length <= 60 &&
      textOf(join(den)).length <= 60;
    if (!ok) {
      last.push(...tail);
      out.push(it);
      continue;
    }
    out.length = s;
    out.push({ atoms: [<Frac num={join(num)} den={join(den)} />, ...tail], frac: true });
    i = next - 1;
  }
  return out;
}

/** index of the bracket closing the one at i */
function closing(atoms: Atom[], i: number): number {
  let d = 0;
  for (let k = i; k < atoms.length; k++) {
    if (atoms[k] === "(") d++;
    if (atoms[k] === ")" && --d === 0) return k;
  }
  return -1;
}

const letter = (a: Atom | undefined) => typeof a === "string" && /[A-Za-z0-9]/.test(a);

/** atoms → nodes: brackets and radicals recursed, fractions stacked, lone letters italic */
function typeset(atoms: Atom[]): React.ReactNode[] {
  const items = itemsOf(atoms);
  if (!items) return atoms;
  const src = items.some((i) => textOf(i.atoms) === "/") ? join(stackFractions(items)) : atoms;
  const out: React.ReactNode[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push(text);
    text = "";
  };
  for (let i = 0; i < src.length; i++) {
    const a = src[i];
    const j = src[i] === "(" ? closing(src, i) : src[i] === "√" && src[i + 1] === "(" ? closing(src, i + 1) : -1;
    if (a === "√" && j > 0) {
      flush();
      out.push(
        <span data-root="" className="whitespace-nowrap">
          √{h("span", { className: "inline-block border-t border-black px-[2px]" }, ...typeset(src.slice(i + 2, j)))}
        </span>,
      );
      i = j;
    } else if (a === "(" && j > 0) {
      flush();
      out.push("(", ...typeset(src.slice(i + 1, j)), ")");
      i = j;
    } else if (typeof a !== "string") {
      flush();
      out.push(a);
    } else if (
      /[A-Za-zα-ωΔ]/.test(a) &&
      !letter(src[i - 1]) &&
      !letter(src[i + 1]) &&
      src[i + 1] !== "." &&
      src[i + 1] !== "-"
    ) {
      flush();
      out.push(<i>{a}</i>);
    } else text += a;
  }
  flush();
  return out;
}

/**
 * The expression column of a calculation row. Prose, plain values and `inline` text (tables, headings) come
 * back as they were, with the subscripts set.
 */
export function Expr({ children, inline }: { children: React.ReactNode; inline?: boolean }) {
  const atoms = flatten(children);
  const text = textOf(atoms);
  const words = text.match(/[A-Za-z]{4,}/g)?.length ?? 0;
  if (inline || !/[=≤≥√]/.test(text) || words > 5) return h(React.Fragment, null, ...group(atoms));
  // a line breaks before a second "=", or after the ";" between two statements
  const parts: Atom[][] = [[]];
  let depth = 0;
  atoms.forEach((a, i) => {
    if (a === "(" || a === "[") depth++;
    if (a === ")" || a === "]") depth--;
    const cur = parts[parts.length - 1];
    if (depth === 0 && atoms[i - 1] === " " && cur.includes("=") && (a === "=" || atoms[i - 2] === ";")) parts.push([]);
    parts[parts.length - 1].push(a);
  });
  // fractions look ahead for the "=" that follows them, so each part is set with the next sign in view
  return (
    <span className="text-[1.06em]" style={{ fontFamily: MATH_FONT }}>
      {h(
        React.Fragment,
        null,
        ...parts.flatMap((p, k) => {
          const more = parts[k + 1]?.[0] === "=";
          const set = typeset(more ? [...p, "="] : p);
          if (more) {
            const lastNode = set.pop();
            const t = typeof lastNode === "string" ? lastNode.replace(/=$/, "") : "";
            if (t) set.push(t);
          }
          return [h("span", { className: "inline-block max-w-full" }, ...set), " "];
        }),
      )}
    </span>
  );
}

/** consecutive characters back into strings */
function group(atoms: Atom[]): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  for (const a of atoms) {
    const k = out.length - 1;
    if (typeof a === "string" && typeof out[k] === "string") out[k] = (out[k] as string) + a;
    else out.push(a);
  }
  return out;
}
