// In-memory stand-in for the parts of the Technitium HTTP API the extension uses.
// The allowed/list and temporaryDisableBlocking behaviour mirrors DnsServerCore.
const http = require("node:http");

const CLIENT_IP = "10.0.0.5";
// DnsServerResponseType; like the real server, filters accept the number or the name.
const RESPONSE_TYPES = [
  "",
  "Authoritative",
  "Recursive",
  "Cached",
  "Blocked",
  "UpstreamBlocked",
  "UpstreamBlockedCached",
];

async function startMockTechnitium() {
  const mock = {
    blocking: true,
    pausedUntil: null,
    allowed: new Set(),
    clientIps: [CLIENT_IP], // addresses this device's lookups arrive from
    probes: [], // hostnames looked up to detect them
    logEntries: [],
    token: "token",
    loggerClass: "QueryLogsSqlite.App",
    hanging: false,
    acceptsHeader: true, // false: like Technitium before version 15
    requests: [], // { path, params, header }
    failing: new Map(), // API path -> "down" (HTTP 500) | "denied" (API error)
    delays: new Map(), // API path -> ms before the response is sent
  };

  function listAllowed(domain) {
    // Like the real server: descends while there is exactly one sub zone and no records.
    for (;;) {
      if (mock.allowed.has(domain)) {
        return { domain, zones: [], records: [{ name: domain, type: "SOA" }] };
      }
      const subs = new Set(
        [...mock.allowed]
          .filter((d) => d.endsWith(`.${domain}`))
          .map((d) => d.slice(0, -domain.length - 1).split(".").pop()),
      );
      if (subs.size !== 1) return { domain, zones: [...subs], records: [] };
      domain = `${[...subs][0]}.${domain}`;
    }
  }

  function queryLogs(p) {
    if (p.get("classPath") !== mock.loggerClass) {
      throw new Error("DNS application was not found.");
    }
    const qname = p.get("qname");
    if (qname?.startsWith("tac-probe-")) {
      if (!mock.probes.includes(qname)) mock.probes.push(qname);
      return mock.clientIps.map((clientIpAddress) => ({
        qname,
        clientIpAddress,
        responseType: "Authoritative",
        rcode: "NxDomain",
      }));
    }

    const type = p.get("responseType");
    const typeName = RESPONSE_TYPES[type] || type;
    if (type && !RESPONSE_TYPES.includes(typeName)) {
      throw new Error(`Requested value '${type}' was not found.`);
    }
    return mock.logEntries
      .map((e) => ({
        clientIpAddress: CLIENT_IP,
        rcode: "NoError",
        timestamp: new Date(Date.now() - 1000).toISOString(),
        ...e,
      }))
      .filter(
        (e) =>
          (!qname || e.qname === qname) &&
          (!type || e.responseType === typeName) &&
          (!p.get("rcode") || e.rcode === p.get("rcode")) &&
          (!p.get("clientIpAddress") ||
            e.clientIpAddress === p.get("clientIpAddress")) &&
          (!p.get("start") || e.timestamp >= p.get("start")) &&
          (!p.get("end") || e.timestamp <= p.get("end")),
      )
      .slice(0, Number(p.get("entriesPerPage")));
  }

  const handlers = {
    "/api/settings/get": () => ({
      enableBlocking: mock.blocking,
      ...(!mock.blocking && mock.pausedUntil > Date.now()
        ? { temporaryDisableBlockingTill: new Date(mock.pausedUntil).toISOString() }
        : {}),
    }),
    "/api/settings/set": (p) => {
      mock.blocking = p.get("enableBlocking") === "true";
      return {};
    },
    "/api/settings/temporaryDisableBlocking": (p) => {
      mock.blocking = false;
      mock.pausedUntil = Date.now() + Number(p.get("minutes")) * 60_000;
      return {
        temporaryDisableBlockingTill: new Date(mock.pausedUntil).toISOString(),
      };
    },
    "/api/apps/list": () => ({
      apps: [
        {
          name: "Query Logs (Sqlite)",
          dnsApps: [{ classPath: mock.loggerClass, isQueryLogger: true }],
        },
      ],
    }),
    "/api/allowed/list": (p) => listAllowed(p.get("domain") || ""),
    "/api/allowed/add": (p) => {
      mock.allowed.add(p.get("domain"));
      return {};
    },
    "/api/allowed/delete": (p) => {
      mock.allowed.delete(p.get("domain"));
      return {};
    },
    "/api/cache/delete": () => ({}),
    "/api/logs/query": (p) => ({ entries: queryLogs(p) }),
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (mock.hanging) return; // accepts the connection, never answers
    if (req.method === "HEAD") {
      res.end(); // reachability check
      return;
    }
    if (url.pathname === "/page") {
      res.setHeader("content-type", "text/html");
      res.end("<h1>Test page</h1>");
      return;
    }

    const header = req.headers.authorization;
    mock.requests.push({ path: url.pathname, params: url.searchParams, header });
    const delay = mock.delays.get(url.pathname);
    if (delay) await new Promise((r) => setTimeout(r, delay));

    const failure = mock.failing.get(url.pathname);
    const handler = handlers[url.pathname];
    if (failure === "down" || !handler) {
      res.statusCode = handler ? 500 : 404;
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    const token =
      (mock.acceptsHeader && header?.replace(/^Bearer /, "")) ||
      url.searchParams.get("token");
    let body;
    try {
      if (!token && !mock.acceptsHeader) {
        throw new Error("Parameter 'token' missing.");
      }
      if (failure === "denied") throw new Error("Access was denied.");
      body =
        token === mock.token
          ? { status: "ok", response: handler(url.searchParams) }
          : { status: "invalid-token", errorMessage: "Invalid token." };
    } catch (e) {
      body = { status: "error", errorMessage: e.message };
    }
    res.end(JSON.stringify(body));
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  mock.baseUrl = `http://127.0.0.1:${server.address().port}`;
  mock.close = () => {
    server.closeAllConnections();
    return new Promise((r) => server.close(r));
  };
  return mock;
}

module.exports = { startMockTechnitium, CLIENT_IP };
