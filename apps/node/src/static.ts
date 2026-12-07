import { statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const INDEX = "index.html";
// Vite emits content-hashed file names under assets/, so they never change in place.
const HASHED_PREFIX = "/assets/";
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";

const notFound = () => new Response("Not Found", { status: 404 });

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// Serves the built web app like Cloudflare's assets with single-page-application fallback:
// a file if it exists, otherwise index.html. Paths that escape the web dir are 404.
export function serveStatic(webDir: string, pathname: string): Response {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return notFound();
  }
  if (decoded.includes("\0")) return notFound();
  const root = resolve(webDir);
  const target = resolve(root, `.${decoded}`);
  if (target !== root && !target.startsWith(root + sep)) return notFound();

  if (target !== root && isFile(target)) {
    const cache = decoded.startsWith(HASHED_PREFIX) ? IMMUTABLE : REVALIDATE;
    return new Response(Bun.file(target), { headers: { "Cache-Control": cache } });
  }
  const index = join(root, INDEX);
  if (!isFile(index)) return notFound();
  return new Response(Bun.file(index), { headers: { "Cache-Control": REVALIDATE } });
}
