import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.js";

class MockKV {
  constructor() { this.map = new Map(); }
  async get(key, opts = {}) {
    if (!this.map.has(key)) return null;
    const value = this.map.get(key);
    return opts.type === "json" ? JSON.parse(value) : value;
  }
  async put(key, value) { this.map.set(key, String(value)); }
  async delete(key) { this.map.delete(key); }
  async list({ prefix = "", cursor } = {}) {
    const names = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const slice = names.slice(start, start + 1000);
    const next = start + slice.length;
    return {
      keys: slice.map((name) => ({ name })),
      list_complete: next >= names.length,
      cursor: next >= names.length ? undefined : String(next),
    };
  }
}

const ADMIN = "admin-token";
const READ = "read-token";
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s) => Buffer.from(s, "base64").toString("utf8");
const admin = { authorization: `Bearer ${ADMIN}` };
const jsonHeaders = { ...admin, "content-type": "application/json" };

function makeEnv() {
  return { SUBS: new MockKV(), ADMIN_TOKEN: ADMIN, READ_TOKEN: READ };
}

function call(env, method, path, body, headers = {}) {
  const init = { method, headers };
  if (body !== undefined && body !== null) init.body = body;
  return worker.fetch(new Request(`https://sub.example.workers.dev${path}`, init), env);
}

const ARGO_LINK = "vless://11111111-2222-3333-4444-555555555555@saas.sin.fan:443?encryption=none&security=tls&sni=argo.example&type=ws&host=argo.example&path=%2Fws#Argo";
const DIRECT_LINK = "vless://11111111-2222-3333-4444-555555555555@192.0.2.10:8443?encryption=none&security=reality&sni=www.bing.com&fp=chrome&pbk=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq&sid=abcd&type=tcp#Direct";
const VMESS_LINK = "vmess://" + b64(JSON.stringify({ v: "2", ps: "Argo-VMess", add: "saas.sin.fan", port: "443", id: "11111111-2222-3333-4444-555555555555", aid: "0", scy: "auto", net: "ws", type: "none", host: "argo.example", path: "/ws", tls: "tls", sni: "argo.example" }));

async function setup(env) {
  const body = b64([ARGO_LINK, DIRECT_LINK, VMESS_LINK].join("\n"));
  const res = await call(env, "POST", "/api/v1/report/m1", body, admin);
  assert.equal(res.status, 200);
}

test("preferred: off by default, links untouched", async () => {
  const env = makeEnv();
  await setup(env);
  const res = await call(env, "GET", `/sub/all/${READ}?format=links`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /@saas\.sin\.fan:443/);
  assert.match(text, /@192\.0\.2\.10:8443/);
});

test("preferred: replaces only matching server host, keeps port and params", async () => {
  const env = makeEnv();
  await setup(env);
  const put = await call(env, "PUT", "/api/v1/preferred", JSON.stringify({ host: "cf.090227.xyz", port: 0, match: "saas.sin.fan" }), jsonHeaders);
  assert.equal(put.status, 200);
  const body = await put.json();
  assert.equal(body.preferred.host, "cf.090227.xyz");
  assert.deepEqual(body.preferred.match, ["saas.sin.fan"]);

  const res = await call(env, "GET", `/sub/all/${READ}?format=links`);
  const text = await res.text();
  const lines = text.trim().split("\n");
  assert.equal(lines.length, 3);
  const vless = lines.find((l) => l.startsWith("vless://") && l.includes("Argo"));
  assert.ok(vless, "argo vless link present");
  assert.match(vless, /@cf\.090227\.xyz:443\?/);
  assert.match(vless, /sni=argo\.example/);
  assert.match(vless, /path=%2Fws/);
  assert.match(vless, /#Argo$/);
  const direct = lines.find((l) => l.includes("Direct"));
  assert.match(direct, /@192\.0\.2\.10:8443\?/);
  const vm = lines.find((l) => l.startsWith("vmess://"));
  const cfg = JSON.parse(unb64(vm.slice("vmess://".length)));
  assert.equal(cfg.add, "cf.090227.xyz");
  assert.equal(cfg.port, "443");
  assert.equal(cfg.host, "argo.example");
});

test("preferred: custom port is applied", async () => {
  const env = makeEnv();
  await setup(env);
  await call(env, "PUT", "/api/v1/preferred", JSON.stringify({ host: "162.159.192.1", port: 2053, match: ["saas.sin.fan"] }), jsonHeaders);
  const text = await (await call(env, "GET", `/sub/all/${READ}?format=links`)).text();
  assert.match(text, /@162\.159\.192\.1:2053\?/);
  assert.match(text, /@192\.0\.2\.10:8443\?/);
});

test("preferred: applies to clash and base64 output too", async () => {
  const env = makeEnv();
  await setup(env);
  await call(env, "PUT", "/api/v1/preferred", JSON.stringify({ host: "cf.090227.xyz", match: ["saas.sin.fan"] }), jsonHeaders);
  const clash = await (await call(env, "GET", `/sub/all/${READ}?format=clash`, null, { "user-agent": "mihomo/1.19.34" })).text();
  assert.match(clash, /server: "cf\.090227\.xyz"/);
  assert.match(clash, /server: "192\.0\.2\.10"/);
  const base = unb64(await (await call(env, "GET", `/sub/all/${READ}?format=base64`)).text());
  assert.match(base, /@cf\.090227\.xyz:443/);
  assert.match(base, /@192\.0\.2\.10:8443/);
});

test("preferred: disable restores original and invalid input is rejected", async () => {
  const env = makeEnv();
  await setup(env);
  const bad = await call(env, "PUT", "/api/v1/preferred", JSON.stringify({ host: "not a host", match: ["saas.sin.fan"] }), jsonHeaders);
  assert.equal(bad.status, 400);
  await call(env, "PUT", "/api/v1/preferred", JSON.stringify({ host: "cf.090227.xyz", match: ["saas.sin.fan"] }), jsonHeaders);
  const off = await call(env, "PUT", "/api/v1/preferred", JSON.stringify({ enabled: false }), jsonHeaders);
  assert.equal(off.status, 200);
  assert.equal((await off.json()).preferred.enabled, false);
  const text = await (await call(env, "GET", `/sub/all/${READ}?format=links`)).text();
  assert.match(text, /@saas\.sin\.fan:443/);
  const get = await (await call(env, "GET", "/api/v1/preferred", null, admin)).json();
  assert.equal(get.preferred.enabled, false);
});
