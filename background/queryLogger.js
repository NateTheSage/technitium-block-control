// background/queryLogger.js
// Findet die Query-Log-App eines Servers.

import { localizedError } from "./errors.js";
import { listApps } from "./technitiumApi.js";

// Pro Server und nur bis zum Schließen des Browsers gemerkt.
const cacheKey = (server) => `queryLogger:${server.baseUrl} ${server.node || ""}`;

async function detect(server) {
  const { response } = await listApps(server);
  for (const app of response?.apps || []) {
    for (const { isQueryLogger, classPath } of app.dnsApps || []) {
      if (!isQueryLogger) continue;
      const found = { name: app.name, classPath };
      await chrome.storage.session.set({ [cacheKey(server)]: found });
      return found;
    }
  }
  throw localizedError("error_no_query_logger", "No query logging app found");
}

// Ruft `fn(app)` auf. Lehnt der Server eine gemerkte App ab, wurde sie
// möglicherweise ersetzt und wird neu gesucht.
export async function withQueryLogger(server, fn) {
  const key = cacheKey(server);
  const cached = (await chrome.storage.session.get(key))[key];
  if (!cached) return fn(await detect(server));

  try {
    return await fn(cached);
  } catch (e) {
    if (!e.rejected) throw e;
    const app = await detect(server);
    if (app.name === cached.name && app.classPath === cached.classPath) throw e;
    return fn(app);
  }
}
