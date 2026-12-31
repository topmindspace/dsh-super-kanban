// The fixture uses a real package, loopback service and disposable data directory.
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer, Server } from "node:http";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildMiniMax } from "../scripts/build-minimax.mjs";

// Simulate the host's per-launch guard outside the package. Only the assigned
// server receives the guard. Unrelated DSH fixtures keep their own admission.
export async function startGuarded(start, context) {
  const field = "x-test-miniapp", value = randomUUID();
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (port, host, ...rest) {
    if (port === context.listen.port && host === context.listen.host) {
      const emit = this.emit;
      this.emit = function (event, ...args) {
        if (event === "request") {
          const [req, res] = args;
          if (req.headers[field] !== value) {
            res.writeHead(401).end();
            return true;
          }
          delete req.headers[field];
        }
        return emit.call(this, event, ...args);
      };
    }
    return listen.call(this, port, host, ...rest);
  };
  try {
    const { dispose } = await start(context);
    return { dispose, headers: { [field]: value } };
  } finally { Server.prototype.listen = listen; }
}

export async function packagedHost(home, { agent } = {}) {
  const { folder } = await buildMiniMax({ outDir: join(home, "build") });
  const { start } = await import(pathToFileURL(join(folder, "miniapp/node/server.mjs")));
  // Share the immutable build only. Each launch still gets its own port,
  // data directory, loopback guard and service lifetime.
  const newBoard = root => startBoard(start, folder, join(root, "local"), agent);
  return { ...await newBoard(home), newBoard };
}

async function startBoard(start, folder, dataDir, agent) {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  await mkdir(dataDir);
  const app = await startGuarded(start, { dataDir, agent, pluginRoot: folder, listen: { host: "127.0.0.1", port }, signal: new AbortController().signal });
  const url = "http://127.0.0.1:" + port;
  return { url, ...app };
}
