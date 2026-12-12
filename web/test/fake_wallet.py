"""A stand-in for the Adena wallet, for testing the website without a person.

It gives the page a `window.adena` with the calls the site uses, and signs
with gnokey from a folder of throwaway test keys that have empty passwords.
It follows Adena's documented request and response shapes, so the site's own
wallet code runs unchanged. It is only ever loaded by the tests.
"""
import json, os, re, subprocess, tempfile

INIT_JS = """
window.adena = (() => {
  const ask = async (method, payload) => JSON.parse(await window.__wallet(JSON.stringify({ method, payload })));
  return {
    AddEstablish: (name) => ask("AddEstablish", { name }),
    GetAccount: () => ask("GetAccount", {}),
    SwitchNetwork: (chainId) => ask("SwitchNetwork", { chainId }),
    AddNetwork: (network) => ask("AddNetwork", network),
    DoContract: (tx) => ask("DoContract", tx),
    On: () => {},
  };
})();
"""


class Wallet:
    def __init__(self, gnokey, home, name, remote, chain_id, env=None):
        self.gnokey, self.home, self.name, self.remote, self.chain_id = gnokey, home, name, remote, chain_id
        self.env = {**os.environ, **(env or {})}
        self.connected = False
        self.sent = []  # every transaction asked for: (number of messages, ok)
        self.gas = []  # gas each one used
        out = self._run(["list", "-home", home])
        m = re.search(r"\d+\. %s \(local\) - addr: (g1[0-9a-z]+)" % re.escape(name), out[1])
        if not m:
            raise RuntimeError(f"no key named {name} in {home}")
        self.address = m.group(1)

    def _run(self, args, stdin="\n"):
        r = subprocess.run([self.gnokey] + args, input=stdin, capture_output=True, text=True, env=self.env, timeout=180)
        return r.returncode == 0, (r.stdout or "") + (r.stderr or "")

    @staticmethod
    def _ok(kind, data=None):
        return {"code": 0, "status": "success", "type": kind, "message": "", "data": data or {}}

    @staticmethod
    def _fail(code, kind, message="", data=None):
        return {"code": code, "status": "failure", "type": kind, "message": message, "data": data or {}}

    def handle(self, raw):
        req = json.loads(raw)
        method, p = req["method"], req.get("payload") or {}
        try:
            return json.dumps(getattr(self, "_" + method)(p))
        except Exception as e:  # the page gets a failure, never a hang
            return json.dumps(self._fail(9000, "UNEXPECTED_ERROR", str(e)))

    def _AddEstablish(self, p):
        if self.connected:
            return self._fail(4001, "ALREADY_CONNECTED")
        self.connected = True
        return self._ok("CONNECTION_SUCCESS")

    def _GetAccount(self, p):
        if not self.connected:
            return self._fail(1000, "NOT_CONNECTED")
        return self._ok("GET_ACCOUNT", {"address": self.address, "chainId": self.chain_id, "status": "ACTIVE", "coins": ""})

    def _SwitchNetwork(self, p):
        if p.get("chainId") == self.chain_id:
            return self._fail(4001, "REDUNDANT_CHANGE_REQUEST")
        return self._fail(4001, "UNADDED_NETWORK")

    def _AddNetwork(self, p):
        return self._fail(4000, "ADD_NETWORK_REJECTED")

    def _unsigned(self, args):
        ok, out = self._run(args + ["-broadcast=false", "-chainid", self.chain_id, "-remote", self.remote, "-home", self.home, self.name])
        if not ok:
            raise RuntimeError("could not build the transaction: " + out[-600:])
        return json.loads(out[out.index("{"): out.rindex("}") + 1])

    def _DoContract(self, tx):
        if not self.connected:
            return self._fail(1000, "NOT_CONNECTED")
        fee, gas = f"{int(tx['gasFee'])}ugnot", str(int(tx["gasWanted"]))
        msgs, last = [], None
        with tempfile.TemporaryDirectory() as tmp:
            for i, m in enumerate(tx["messages"]):
                v = m["value"]
                if m["type"] == "/vm.m_call":
                    if v["caller"] != self.address:
                        return self._fail(3001, "ACCOUNT_MISMATCH")
                    a = ["maketx", "call", "-pkgpath", v["pkg_path"], "-func", v["func"]]
                    for arg in v.get("args") or []:
                        a += ["-args", arg]
                    if v.get("send"):
                        a += ["-send", v["send"]]
                elif m["type"] == "/vm.m_addpkg":
                    if v["creator"] != self.address:
                        return self._fail(3001, "ACCOUNT_MISMATCH")
                    d = os.path.join(tmp, f"pkg{i}")
                    os.makedirs(d)
                    for f in v["package"]["files"]:
                        if "/" in f["name"] or f["name"].startswith("."):
                            return self._fail(1002, "INVALID_FORMAT")
                        open(os.path.join(d, f["name"]), "w").write(f["body"])
                    a = ["maketx", "addpkg", "-pkgpath", v["package"]["path"], "-pkgdir", d]
                else:
                    return self._fail(4005, "UNSUPPORTED_TYPE")
                last = self._unsigned(a + ["-gas-fee", fee, "-gas-wanted", gas])
                msgs += last["msg"]
            path = os.path.join(tmp, "tx.json")
            json.dump({"msg": msgs, "fee": last["fee"], "signatures": None, "memo": tx.get("memo") or ""}, open(path, "w"))
            ok, info = self._run(["query", f"auth/accounts/{self.address}", "-remote", self.remote])
            number = re.search(r'"account_number":\s*"(\d+)"', info)
            sequence = re.search(r'"sequence":\s*"(\d+)"', info)
            if not (number and sequence):
                return self._fail(4001, "TRANSACTION_FAILED", "could not read the account")
            ok, out = self._run(["sign", "-tx-path", path, "-chainid", self.chain_id, "-account-number", number.group(1),
                                 "-account-sequence", sequence.group(1), "-insecure-password-stdin", "-home", self.home, self.name])
            if not ok:
                return self._fail(4001, "SIGN_FAILED", out[-400:])
            ok, out = self._run(["broadcast", "-remote", self.remote, path])
        self.sent.append((len(msgs), ok))
        used = re.search(r"GAS USED:\s+(\d+)", out)
        self.gas.append(int(used.group(1)) if used else None)
        if not ok:
            return self._fail(4001, "TRANSACTION_FAILED", "", {"error": out[-3000:]})
        height = re.search(r"HEIGHT:\s+(\d+)", out)
        txhash = re.search(r"TX HASH:\s+(\S+)", out)
        return self._ok("TRANSACTION_SENT", {"height": height.group(1) if height else "", "hash": txhash.group(1) if txhash else ""})
