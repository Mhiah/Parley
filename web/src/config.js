// Where Parley's programs live, per network. Everything the site knows about
// a chain is in this file.
//
// The network is chosen when the site is built: VITE_NETWORK=local npm run dev
// The address the programs live under: the wallet that put them on chain.
// The repo's gno folder is written with this address in its package paths.
export const SOURCE_NS = "g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp";
const NS = SOURCE_NS;
// An earlier test copy, put on chain from a throwaway key while building.
const TEST_COPY_NS = "g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e";

function network({ base, ns = NS, ...rest }) {
  const parley = `gno.land/r/${ns}/${base}`;
  return {
    ...rest,
    paths: {
      groth16: `gno.land/p/${ns}/${base}/groth16`,
      parley,
      zkprivacy: `${parley}/zkprivacy`,
      approved: `${parley}/approved`,
      trackrecord: `${parley}/trackrecord`,
      testtoken: `${parley}/testtoken`,
    },
    // The test token's name in the chain's token registry.
    testTokenKey: `${parley}/testtoken.PTT`,
  };
}

const NETWORKS = {
  // A chain on this machine, started with gnodev from the repo's gno folder.
  local: network({
    base: "parley",
    chainId: "dev",
    chainName: "Local chain",
    rpc: "http://127.0.0.1:26657",
    gnoweb: "http://127.0.0.1:8888",
    label: "Local chain. Test coins only.",
    realValue: false,
  }),
  // Parley on the Onyx testnet.
  onyx: network({
    base: "parley",
    chainId: "onyx-1",
    chainName: "Gno.land Onyx testnet",
    rpc: "https://rpc.onyx.testnets.gno.land",
    gnoweb: "https://onyx.testnets.gno.land",
    faucet: "https://faucet.gno.land",
    label: "Onyx testnet. Test coins only.",
    realValue: false,
  }),
  // The earlier test copy on the Onyx testnet.
  "onyx-test": network({
    ns: TEST_COPY_NS,
    base: "parleytest/parley",
    chainId: "onyx-1",
    chainName: "Gno.land Onyx testnet",
    rpc: "https://rpc.onyx.testnets.gno.land",
    gnoweb: "https://onyx.testnets.gno.land",
    label: "Onyx testnet. Test coins only.",
    realValue: false,
  }),
};

const chosen = import.meta.env?.VITE_NETWORK || "onyx";
if (!NETWORKS[chosen]) throw new Error(`unknown network: ${chosen}`);
export const NET = NETWORKS[chosen];

// The token registry every Gno.land chain carries.
export const TOKEN_REGISTRY = "gno.land/r/nt/grc20reg/v0";

// What the program itself enforces. Kept here so forms can say so before a
// transaction is refused.
export const LIMITS = {
  minOwnerDeposit: 1_000_000,
  minOfferDeposit: 100_000,
  maxDeposit: 1_000_000_000_000,
  maxOffers: 32,
  maxTitle: 80,
  maxDetails: 500,
  minWindow: 60,
  maxOfferWindow: 30 * 24 * 60 * 60,
  maxStepWindow: 7 * 24 * 60 * 60,
};

// Gas asked for each action. Measured on the Onyx testnet, with room to
// spare. The fee is worked out from the gas at FEE_PER_1000_GAS ugnot.
export const GAS = {
  post: 40_000_000,
  postWithToken: 60_000_000,
  offer: 20_000_000,
  handOver: 70_000_000,
  close: 90_000_000,
  closeNoOffers: 25_000_000,
  fund: 30_000_000,
  deliver: 45_000_000,
  simple: 25_000_000,
  withdraw: 30_000_000,
  rule: 15_000_000,
};
export const FEE_PER_1000_GAS = 2;

export const REPO = "https://github.com/Mhiah/Parley";
export const TAGLINE = "Programmable intents and privacy, using ZK.";
export const sourceLink = (path) => `${NET.gnoweb}/${path.replace(/^gno\.land\//, "")}$source`;
export const pageLink = (path) => `${NET.gnoweb}/${path.replace(/^gno\.land\//, "")}`;
