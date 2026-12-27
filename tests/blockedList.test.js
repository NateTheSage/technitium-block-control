const { test } = require("node:test");
const assert = require("node:assert/strict");
const { launch } = require("./helpers/extension.js");

const blocked = (qname, extra) => ({
  qname,
  responseType: "Blocked",
  rcode: "NxDomain",
  ...extra,
});
const secondsAgo = (s) => new Date(Date.now() - s * 1000).toISOString();
const list = async (ext, msg) => {
  const res = await ext.send({ action: "blockedList", ...msg });
  assert.ok(res.ok, res.error);
  return res.items.map(({ domain, kind, count }) => [domain, kind, count]);
};

test("entries are labelled by how they were blocked", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [
    { qname: "typo.test", responseType: "Recursive", rcode: "NxDomain" },
    { qname: "typo.test", responseType: "Cached", rcode: "NxDomain" },
    { qname: "up.test", responseType: "UpstreamBlocked" },
    { qname: "upcached.test", responseType: "UpstreamBlockedCached", rcode: "NxDomain" },
    { qname: "fine.test", responseType: "Recursive" },
    blocked("ads.test"),
  ];
  assert.deepEqual(await list(ext), [
    ["ads.test", "blocked", 1],
    ["up.test", "upstream", 1],
    ["upcached.test", "upstream", 1],
    ["typo.test", "notFound", 2],
  ]);
});

test("a domain that was blocked and not found counts as blocked", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [
    { qname: "ads.test", responseType: "Recursive", rcode: "NxDomain" },
    blocked("ads.test"),
  ];
  assert.deepEqual(await list(ext), [["ads.test", "blocked", 1]]);
});

test("only entries Technitium blocked itself can be allowed", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [
    { qname: "typo.test", responseType: "Recursive", rcode: "NxDomain" },
    { qname: "up.test", responseType: "UpstreamBlocked" },
    blocked("ads.test"),
  ];
  const popup = await ext.openPopup();
  const row = (domain) =>
    popup.locator("#blockedList .rowItem", { hasText: domain });
  await row("typo.test").waitFor();
  assert.equal(await row("ads.test").getByRole("button").count(), 2);
  assert.equal(await row("typo.test").getByRole("button").count(), 0);
  assert.equal(await row("up.test").getByRole("button").count(), 0);
  assert.equal(await row("typo.test").locator(".tag.kind").innerText(), "not found");
  assert.equal(await row("up.test").locator(".tag.kind").innerText(), "upstream");
});

test("normal traffic doesn't push out blocked entries", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [
    ...Array.from({ length: 1000 }, (_, i) => ({
      qname: `site${i}.test`,
      responseType: "Recursive",
    })),
    blocked("ads.test"),
  ];
  assert.deepEqual(await list(ext), [["ads.test", "blocked", 1]]);
});

test("the popup uses the configured log window", async (t) => {
  const ext = await launch(t);
  await ext.storageSet({ logWindowSeconds: 600 });
  ext.server.logEntries = [
    blocked("recent.test", { timestamp: secondsAgo(500) }),
    blocked("old.test", { timestamp: secondsAgo(700) }),
  ];
  const popup = await ext.openPopup();
  const domains = popup.locator("#blockedList .domain");
  await domains.first().waitFor();
  assert.deepEqual(await domains.allInnerTexts(), ["recent.test"]);
});

test("an explicit time range overrides the configured one", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [
    blocked("recent.test", { timestamp: secondsAgo(50) }),
    blocked("new.test", { timestamp: secondsAgo(5) }),
  ];
  const range = { startIso: secondsAgo(10), endIso: secondsAgo(0) };
  assert.deepEqual(await list(ext, range), [["new.test", "blocked", 1]]);
});

test("all addresses of this device are included, others are not", async (t) => {
  const ext = await launch(t);
  ext.server.clientIps = ["10.0.0.5", "fd00::5"];
  ext.server.logEntries = [
    blocked("both.test"),
    blocked("both.test", { clientIpAddress: "fd00::5" }),
    blocked("v6.test", { clientIpAddress: "fd00::5" }),
    blocked("neighbour.test", { clientIpAddress: "10.0.0.9" }),
  ];
  assert.deepEqual(await list(ext), [
    ["both.test", "blocked", 2],
    ["v6.test", "blocked", 1],
  ]);
});

test("a changed address is picked up after five minutes", async (t) => {
  const ext = await launch(t);
  ext.server.logEntries = [
    blocked("home.test"),
    blocked("office.test", { clientIpAddress: "10.9.9.9" }),
  ];
  assert.deepEqual(await list(ext), [["home.test", "blocked", 1]]);
  await list(ext);
  assert.equal(ext.server.probes.length, 1, "the result is cached");

  ext.server.clientIps = ["10.9.9.9"];
  const cached = await ext.storageGet("clientIps");
  await ext.storageSet({
    clientIps: { ...cached, detectedAt: Date.now() - 5 * 60_000 },
  });
  assert.deepEqual(await list(ext), [["office.test", "blocked", 1]]);
});

test("detection stays in home.arpa and never shows up in the list", async (t) => {
  const ext = await launch(t);
  await list(ext);
  const [probe] = ext.server.probes;
  assert.match(probe, /\.home\.arpa$/);
  ext.server.logEntries = [
    { qname: probe, responseType: "Authoritative", rcode: "NxDomain" },
  ];
  assert.deepEqual(await list(ext), []);
});

test("the popup explains when this device isn't in the logs", async (t) => {
  const ext = await launch(t);
  ext.server.clientIps = [];
  const popup = await ext.openPopup();
  await popup.locator("#pageStatus", { hasText: "query logs" }).waitFor({ timeout: 10_000 });
});
