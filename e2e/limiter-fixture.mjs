import { createServer } from "node:http";

// Upstash REST's non-limited result for the attempt and reveal routes.
// Never log request bodies, keys, or headers. This server is Playwright-only.
createServer((req, res) => {
  if (req.method === "GET") return res.end("ready");
  if (req.method !== "POST" || !["/", "/pipeline"].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  req.resume();
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(req.url === "/pipeline" ? [{ result: 0 }] : { result: 0 }));
}).listen(Number(process.argv[2]), "127.0.0.1");
