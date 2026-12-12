// Small helpers for building pages as text, safely. Anything put into a
// template with ${…} is escaped, so text from the chain (titles, details,
// addresses) can never become markup.
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

class Markup {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
const part = (v) => {
  if (v == null || v === false || v === true) return "";
  if (v instanceof Markup) return v.s;
  if (Array.isArray(v)) return v.map(part).join("");
  return esc(v);
};
export function html(strings, ...values) {
  let out = "";
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += part(values[i]);
  });
  return new Markup(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// download hands the person a file made on this device.
export function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// pickFile asks for a file and returns its text.
export function pickFile() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = async () => resolve(input.files[0] ? await input.files[0].text() : null);
    input.click();
  });
}
