// Puts Parley's programs on chain from the wallet that is connected. The
// programs then live under that wallet's own address, and the wallet signs
// every one: no key ever leaves it.
//
// The source is the repo's gno folder, read when the site is built. The only
// change made to it is the address in each package path.
import { html, $, $$ } from "../ui/dom.js";
import { needWallet, tag } from "../ui/parts.js";
import { act } from "../ui/act.js";
import { NET, SOURCE_NS, pageLink } from "../config.js";
import * as chain from "../core/chain.js";
import { addPackage } from "../core/wallet.js";
import { gnot } from "../core/format.js";

export const key = "";
export const title = "Put Parley on chain";

const sources = import.meta.glob(["../../../gno/{p,r}/*/*", "!**/*_test.gno"], { query: "?raw", import: "default" });

// In the order they must go on chain: each one needs those above it.
const PACKAGES = [
  { dir: "p/groth16", name: "groth16", tail: "/groth16", lib: true, gas: 60_000_000, what: "Checks Groth16 proofs. A library other programs import." },
  { dir: "r/testtoken", name: "testtoken", tail: "/testtoken", gas: 60_000_000, what: "PTT, a test token with a faucet, for trying swaps.", optional: true },
  { dir: "r/parley", name: "parley", tail: "", gas: 300_000_000, what: "The main program: requests, offers, deposits and payments." },
  { dir: "r/zkprivacy", name: "zkprivacy", tail: "/zkprivacy", gas: 200_000_000, what: "The privacy rule: checks the two proofs." },
  { dir: "r/approved", name: "approved", tail: "/approved", gas: 60_000_000, what: "Offer rule: only people the owner approved." },
  { dir: "r/trackrecord", name: "trackrecord", tail: "/trackrecord", gas: 60_000_000, what: "Offer rule: only people with finished deals." },
];

const FOLDER = "parley.deploy.folder";
const folderNow = () => {
  try {
    return sessionStorage.getItem(FOLDER) || "";
  } catch (e) {
    return "";
  }
};

export function pathsFor(address, folder) {
  const mid = folder ? `${folder}/` : "";
  return { r: `gno.land/r/${address}/${mid}parley`, p: `gno.land/p/${address}/${mid}parley` };
}
const pathOf = (pkg, base) => (pkg.lib ? base.p : base.r) + pkg.tail;

// filesFor reads one package's source and points it at the new address.
export async function filesFor(pkg, base) {
  const from = pathsFor(SOURCE_NS, "");
  const files = [];
  for (const [file, read] of Object.entries(sources)) {
    const m = file.match(/\/gno\/([pr]\/[^/]+)\/([^/]+)$/);
    if (!m || m[1] !== pkg.dir) continue;
    const name = m[2];
    if (name.endsWith("_test.gno") || !(name.endsWith(".gno") || name === "gnomod.toml")) continue;
    const body = (await read()).replaceAll(from.r, base.r).replaceAll(from.p, base.p);
    if (base.r !== from.r && body.includes(SOURCE_NS)) throw new Error(`${pkg.dir}/${name} still names the old address. Nothing was sent.`);
    files.push({ name, body });
  }
  if (!files.some((f) => f.name === "gnomod.toml") || files.length < 2) throw new Error(`The source of ${pkg.dir} is missing from this build.`);
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return files;
}

export async function load(ctx) {
  const d = { me: ctx.me, folder: folderNow() };
  if (!ctx.me) return d;
  d.base = pathsFor(ctx.me, d.folder);
  d.balance = await chain.balance(ctx.me).catch(() => null);
  d.rows = await Promise.all(PACKAGES.map(async (pkg) => ({ pkg, path: pathOf(pkg, d.base), status: await chain.packageStatus(pathOf(pkg, d.base)) })));
  return d;
}

export const watch = (d) => (d.rows ? d.rows.map((r) => r.status).join(",") : "");

export function view(d) {
  if (!d.me) {
    return html`<main class="page"><h1>Put Parley on chain</h1><div class="cols" style="margin-top: 30px;">
      ${needWallet("The programs go on chain under the address of the wallet you connect, and that wallet signs each one.")}</div></main>`;
  }
  const next = d.rows.find((r) => r.status !== "live" && !(r.pkg.optional && r.status === "absent" && d.rows.find((x) => x.pkg.name === "parley").status === "live"));
  const waiting = d.rows.some((r) => r.status !== "live" && r.status !== "absent");
  const row = (r) => {
    const isNext = next && r === next && !waiting;
    return html`<tr>
      <td><b>${r.pkg.name}</b><div class="small quiet">${r.pkg.what}</div><div class="small" style="overflow-wrap: anywhere;">${r.status === "live" ? html`<a href="${pageLink(r.path)}">${r.path}</a>` : r.path}</div></td>
      <td>${r.status === "live" ? tag("On chain", "won") : r.status === "absent" ? html`<span class="quiet">Not yet</span>` : tag("Sent. Waiting to go live.", "now")}</td>
      <td class="num" data-area>${r.status === "absent" ? html`<button class="btn slim ${isNext ? "go" : ""}" type="button" data-put="${r.pkg.name}" ${isNext || (r.pkg.optional && !waiting) ? "" : html`disabled`}>Put on chain</button>` : ""}</td>
    </tr>`;
  };
  const allLive = d.rows.every((r) => r.status === "live" || r.pkg.optional);
  return html`<main class="page">
    <h1>Put Parley on chain</h1>
    <p class="lead">This page is for whoever runs Parley. It puts the six programs on ${NET.chainName} under the address in your wallet. Your wallet shows each one and signs it. Go from top to bottom: each program needs the ones above it.</p>
    <div class="cols" style="margin-top: 30px;">
      <div class="stack">
        <div class="sheet"><div class="head"><h3>The programs</h3><span class="quiet">${NET.chainName}</span></div>
          <div class="body tablebody scroll"><table>${d.rows.map(row)}</table></div></div>
        ${allLive
          ? html`<div class="note pub"><b>Everything is on chain.</b><p class="small" style="margin-top: 6px;">The main program is at <a href="${pageLink(d.base.r)}">${d.base.r}</a>. The site has to be pointed at this address before people can use it.</p></div>`
          : ""}
      </div>
      <div class="stack">
        <div class="sheet"><div class="head"><h3>Before you start</h3></div><div class="body stack">
          <div class="rows" style="grid-template-columns: 130px 1fr;">
            <div class="k">Account</div><div style="overflow-wrap: anywhere;">${d.me}</div>
            <div class="k">It holds</div><div>${d.balance === null ? "unknown" : gnot(d.balance)}</div>
          </div>
          <div class="note warn"><b>A path is permanent.</b><p class="small" style="margin-top: 6px;">Once a program is at a path, that path can never hold anything else, and the program cannot be changed.</p></div>
          <div class="note"><b>The chain keeps a storage deposit.</b><p class="small" style="margin-top: 6px;">On the Onyx testnet the six programs locked about 23 GNOT between them, plus a small fee each. Your wallet shows the fee before you sign.</p></div>
          <label class="field"><span>Folder, for a trial copy</span><div class="input"><input name="folder" value="${d.folder}" autocomplete="off" placeholder="leave empty for the real copy"></div>
            <em>Empty puts the main program at ${pathsFor(d.me, "").r}. A folder name such as trial1 puts a separate copy under it.</em><span class="err" data-err="folder"></span></label>
        </div></div>
      </div>
    </div>
  </main>`;
}

export function bind(root, d, ctx) {
  const folder = $('input[name="folder"]', root);
  folder?.addEventListener("change", () => {
    const v = folder.value.trim();
    const err = $('[data-err="folder"]', root);
    if (v && !/^[a-z][a-z0-9_]{0,30}$/.test(v)) {
      err.textContent = "Use lowercase letters, digits and underscores, starting with a letter.";
      return;
    }
    try {
      sessionStorage.setItem(FOLDER, v);
    } catch (e) {}
    ctx.refresh();
  });
  for (const b of $$("[data-put]", root)) {
    const r = d.rows.find((x) => x.pkg.name === b.dataset.put);
    b.addEventListener("click", () =>
      act(
        b,
        async (say) => {
          say("Reading the source.");
          const files = await filesFor(r.pkg, d.base);
          return { calls: [addPackage(r.path, r.pkg.name, files)], gas: r.pkg.gas };
        },
        async () => {
          // Some networks hold a new program back for a moment before it runs.
          for (let i = 0; i < 60; i++) {
            if ((await chain.packageStatus(r.path)) === "live") break;
            await new Promise((done) => setTimeout(done, 3000));
          }
          await ctx.refresh();
        },
      ),
    );
  }
}
