// Shows what is in dist/, with the 404 page and the folder that GitHub Pages would use.
//
//   node serve.mjs 4030
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE } from "./src/layout.mjs";

const dist = fileURLToPath(new URL("dist/", import.meta.url));
const port = Number(process.argv[2]) || 4030;
const TYPES = {
  ".html": "text/html",
  ".css": "text/css",
  ".json": "application/json",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
  ".webmanifest": "application/manifest+json",
  ".md": "text/markdown",
  ".txt": "text/plain",
};
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (!pathname.startsWith(BASE)) return response.writeHead(302, { location: BASE }).end();
  let file = posix.normalize(decodeURIComponent(pathname.slice(BASE.length)) || "index.html");
  if (file.endsWith("/")) file += "index.html";
  const found = file.startsWith("..") ? null : await readFile(join(dist, file)).catch(() => null);
  const type = TYPES[extname(file)] ?? "text/plain";
  response.writeHead(found ? 200 : 404, { "content-type": `${found ? type : "text/html"}; charset=utf-8` });
  response.end(found ?? (await readFile(join(dist, "404.html"))));
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}${BASE}`));
