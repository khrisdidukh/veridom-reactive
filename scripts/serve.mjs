// Tiny static server for the web app: npm run web  ->  http://localhost:5173/?network=local
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./common.mjs";

const DIR = path.join(ROOT, "web");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".png": "image/png" };
const port = Number(process.env.PORT || 5173);
http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(DIR, url.endsWith("/") ? url + "index.html" : url);
  if (!file.startsWith(DIR) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`http://localhost:${port}/`));
