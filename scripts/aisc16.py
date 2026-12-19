# Convert the AISC Shapes Database v16.0 CSVs shipped in steelpy 1.1.1 ("shape files/") to
# src/engine/data/aisc16.json in HouseCalc names. Usage: python3 -I scripts/aisc16.py <shape files dir> <out.json>
import csv, json, sys
SRC = sys.argv[1]; OUT = sys.argv[2]
def rows(f):
    with open(f"{SRC}/{f}", newline="", encoding="utf-8") as h:
        return list(csv.DictReader(h))
def num(v):
    v = (v or "").strip()
    return None if v in ("", "–", "—", "-") else float(v)
def tok(t, mode):
    p = t.split("_")
    if len(p) == 1: return p[0]
    if mode == "dec": return f"{p[0]}.{p[1]}"
    if len(p) == 2: return f"{p[0]}/{p[1]}"
    return f"{p[0]}-{p[1]}/{p[2]}"
def hss_dim(t):
    p = t.split("_")
    if len(p) == 1: return p[0]
    w = int(p[0]) + int(p[1]) / int(p[2])
    return f"{w:g}"
def name_of(fam, s):
    if fam in ("W", "C"):
        a, b = s.split("X"); return f"{a}x{tok(b, 'dec')}"
    if fam == "HSSR":
        a, b = s[3:].split("X"); return f"HSS{tok(a, 'dec')}x{tok(b, 'dec')}"
    if fam == "HSS":
        h, b, t = s[3:].split("X"); return f"HSS{hss_dim(h)}x{hss_dim(b)}x{tok(t, 'frac')}"
    if fam == "L":
        a, b, t = s[1:].split("X"); return f"L{tok(a, 'frac')}x{tok(b, 'frac')}x{tok(t, 'frac')}"
    if fam == "PIPE":
        core = s[4:]; i = len(core.rstrip("STDX")); return f"Pipe{tok(core[:i], 'frac')}{core[i:]}"
COLS = {
    "W": ("W_shapes.csv", ["weight", "area", "d", "tw", "bf", "tf", "k", "Ix", "Sx", "Zx", "rx", "Iy", "Sy", "Zy", "ry", "J", "Cw", "rts", "ho"]),
    "C": ("C_shapes.csv", ["weight", "area", "d", "tw", "bf", "tf", "k", "Ix", "Sx", "Zx", "rx", "Iy", "Sy", "Zy", "ry", "J", "Cw", "rts", "ho"]),
    "HSS": ("HSS_shapes.csv", ["weight", "area", "Ht", "B", "tnom", "tdes", "Ix", "Sx", "Zx", "rx", "Iy", "Sy", "Zy", "ry", "J", "C"]),
    "HSSR": ("HSS_R_shapes.csv", ["weight", "area", "OD", "tnom", "tdes", "Ix", "Sx", "Zx", "rx", "J", "C"]),
    "PIPE": ("PIPE_shapes.csv", ["weight", "area", "OD", "tnom", "tdes", "Ix", "Sx", "Zx", "rx", "J"]),
    "L": ("L_shapes.csv", ["weight", "area", "x", "y", "rx", "ry", "rz"]),
}
out = {"source": "AISC Shapes Database v16.0 (copy distributed in the steelpy 1.1.1 package)", "columns": {}, "shapes": {}}
for fam, (f, cols) in COLS.items():
    out["columns"][fam] = cols
    tab = {}
    for r in rows(f):
        n = name_of(fam, r["shape"])
        vals = [num(r[c]) for c in cols]
        if any(v is None for v in vals): sys.exit(f"missing value in {fam} {r['shape']}")
        if n in tab: sys.exit(f"duplicate {n}")
        tab[n] = vals
    out["shapes"][fam] = tab
with open(OUT, "w") as h: json.dump(out, h, separators=(",", ":"))
print({k: len(v) for k, v in out["shapes"].items()})
