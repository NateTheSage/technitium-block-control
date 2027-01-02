// Behaviour that only exists in Firefox.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { launch } = require("./helpers/extension.js");

const skip = process.env.TAC_BROWSER !== "firefox";

// Encrypted DNS server (RFC 8484) that knows example.com and nothing else.
async function startDnsOverHttps(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tac-doh-"));
  const [key, cert] = ["key.pem", "cert.pem"].map((f) => path.join(dir, f));
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
      "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert],
    { stdio: "ignore" },
  );
  const options = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true });

  const names = [];
  const server = https.createServer(options, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const dns = new URL(req.url, "https://x").searchParams.get("dns");
    const query = dns ? Buffer.from(dns, "base64url") : Buffer.concat(chunks);

    let end = 12;
    const labels = [];
    while (query[end]) {
      labels.push(query.toString("latin1", end + 1, end + 1 + query[end]));
      end += query[end] + 1;
    }
    const type = query.readUInt16BE(end + 1);
    const name = labels.join(".");
    names.push(name);

    const known = name === "example.com";
    const answer =
      known && type === 1
        ? Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1])
        : Buffer.alloc(0);
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(known ? 0x8180 : 0x8183, 2); // NOERROR or NXDOMAIN
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(answer.length ? 1 : 0, 6);
    res.setHeader("content-type", "application/dns-message");
    res.end(Buffer.concat([header, query.subarray(12, end + 5), answer]));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `https://127.0.0.1:${server.address().port}/dns-query`, names };
}

async function testConnection(ext) {
  const options = await ext.openOptions();
  await options.click("#test");
  await options.locator("#testResults li", { hasText: "Firefox" }).waitFor();
}

test("the connection test notices Firefox's own encrypted DNS", { skip }, async (t) => {
  const doh = await startDnsOverHttps(t);
  const ext = await launch(t, {
    firefoxPrefs: {
      "network.trr.mode": 2, // like "Increased protection": falls back to normal DNS
      "network.trr.uri": doh.url,
      "network.trr.wait-for-portal": false,
      "network.trr.confirmationNS": "skip",
    },
  });
  // The mock always sees the probe, as Technitium would through the fallback.
  await testConnection(ext);
  assert.ok(doh.names.includes("example.com"));
  assert.ok(doh.names.some((n) => n.startsWith("tac-probe-")), "asked encrypted DNS first");
});
