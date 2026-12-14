// Turning chain values into words and back.

const UNIT = 1_000_000n;

// units(3100000n, 6) -> "3.1". Works for GNOT (6 places) and any token.
export function units(amount, decimals = 6) {
  const n = BigInt(amount);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const scale = 10n ** BigInt(decimals);
  const whole = (abs / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let frac = (abs % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return (neg ? "-" : "") + whole + (frac ? "." + frac : "");
}
export const gnot = (ugnot) => `${units(ugnot, 6)} GNOT`;

// parseUnits("3.1", 6) -> 3100000n. Returns null for anything that is not a
// plain positive number with at most `decimals` places.
export function parseUnits(text, decimals = 6) {
  // Text copied from a chat or a document can carry characters that cannot be seen.
  const t = String(text).replace(/[\u200B-\u200D\u2060\uFEFF,]/g, "").trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > decimals) return null;
  const n = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return n > 0n ? n : null;
}
export const parseGnot = (text) => parseUnits(text, 6);

export function shortAddr(a) {
  if (!a || a.length < 12) return a || "";
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// when(1797001092) -> "10 Dec, 09:12", in the reader's own time zone.
export function when(seconds) {
  const d = new Date(Number(seconds) * 1000);
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

// span(100800) -> "1 day 4 hours". The two largest parts only.
export function span(seconds) {
  let s = Math.max(0, Math.floor(Number(seconds)));
  if (s < 60) return s === 1 ? "1 second" : `${s} seconds`;
  const parts = [];
  for (const [name, size] of [["day", 86400], ["hour", 3600], ["minute", 60]]) {
    const n = Math.floor(s / size);
    s -= n * size;
    if (n > 0) parts.push(`${n} ${name}${n === 1 ? "" : "s"}`);
    if (parts.length === 2) break;
  }
  return parts.join(" ");
}

export const KINDS = [
  ["job", "Job"],
  ["swap", "Swap"],
  ["supplies", "Supplies"],
  ["computing", "Computing"],
  ["other", "Other"],
];
export const kindName = (k) => (KINDS.find(([id]) => id === k) || [k, k])[1];

export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
