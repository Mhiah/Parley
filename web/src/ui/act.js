// Runs one action from a button: the work on this device, then the wallet,
// then a fresh read of the chain. What is happening is said next to the
// button, and the button cannot be pressed twice.
import * as wallet from "../core/wallet.js";

let running = 0;
export const busy = () => running > 0;

export const NO_WALLET = "This needs the Adena wallet, a browser extension for Chrome on a computer. Install it from adena.app, then reload this page.";

function statusLine(button) {
  const area = button.closest("[data-area]") || button.parentElement;
  let line = area.querySelector(":scope > .status");
  if (!line) {
    line = document.createElement("p");
    line.className = "status small";
    line.setAttribute("role", "status");
    area.appendChild(line);
  }
  return (text, tone = "") => {
    line.textContent = text;
    line.className = `status small ${tone}`;
  };
}

// build(say) returns {calls, gas}. after(tx, sent) runs once the chain has
// taken it.
export async function act(button, build, after) {
  if (button.disabled) return;
  const say = statusLine(button);
  if (!wallet.hasWallet()) return say(NO_WALLET, "bad");
  running++;
  button.disabled = true;
  try {
    if (!wallet.account().ready) {
      say("Connect your wallet. Adena will ask you.");
      await wallet.connect(); // the page is drawn again for the connected account
      return;
    }
    const tx = await build(say);
    say(tx.calls.length > 1 ? `Confirm it in your wallet. It is one transaction with ${tx.calls.length} calls.` : "Confirm it in your wallet.");
    const sent = await wallet.send(tx.calls, { gas: tx.gas });
    say("The chain has taken it.", "good");
    await after?.(tx, sent);
  } catch (e) {
    say(e?.message === "NO_WALLET" ? NO_WALLET : e?.message || String(e), "bad");
  } finally {
    running--;
    if (button.isConnected) button.disabled = false;
  }
}
