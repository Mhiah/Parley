// The chain's clock. Deadlines are judged by the time of the chain's latest
// block, which can trail this device's clock by a few seconds.
let offset = 0;
let known = false;
export function sync(chainNow) {
  offset = Number(chainNow) - Date.now() / 1000;
  known = true;
}
export const now = () => Math.floor(Date.now() / 1000 + (known ? offset : 0));
