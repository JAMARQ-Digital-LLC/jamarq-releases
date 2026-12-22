// The update feed: one signed manifest per app and platform, and the files it
// names, from a private bucket. FORMAT.md in updates/ is the contract.
//
// No runtime imports, so it runs under `node --test`. Nothing here logs.

/** The parts of an R2 bucket the feed reads. */
export interface Stored {
  size: number;
  httpEtag: string;
}

export interface Bucket {
  head(key: string): Promise<Stored | null>;
  get(
    key: string,
    options?: { range: { offset: number; length: number } },
  ): Promise<(Stored & { body: ReadableStream }) | null>;
}

export interface Env {
  FEED: Bucket;
  BUILD_VERSION?: string;
  BUILD_COMMIT?: string;
  // One secret per app, APP_KEY_SHA256_<APP>: the SHA-256 of its key in hex.
  // Two, comma-separated, while a key is being replaced.
  [name: string]: unknown;
}

const ROUTE = /^\/v1\/([a-z0-9][a-z0-9-]{0,39})\/(macos-aarch64|windows-x86_64)\/([^/]+)$/;
const SUFFIX: Record<string, string> = {
  "macos-aarch64": "macos-aarch64.app.zip",
  "windows-x86_64": "windows-x86_64-setup.exe",
};
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** The secret that holds an app's key hashes. */
export const secretName = (app: string): string =>
  `APP_KEY_SHA256_${app.toUpperCase().replaceAll("-", "_")}`;

/** Only the manifest and this app's files for this platform are ever served. */
export function isServed(app: string, platform: string, name: string): boolean {
  if (name === "latest") return true;
  const prefix = `${app}-`;
  const suffix = `-${SUFFIX[platform]}`;
  return (
    name.startsWith(prefix) &&
    name.endsWith(suffix) &&
    VERSION.test(name.slice(prefix.length, -suffix.length))
  );
}

/** Takes the same time wherever two strings of one length differ. */
export function sameDigest(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Stands in for an app with no key, so that it costs the same as a wrong key.
const NOBODY = "0".repeat(64);

export async function hasKey(
  env: Env,
  app: string,
  authorization: string | null,
): Promise<boolean> {
  const presented = /^Bearer ([!-~]{1,128})$/.exec(authorization ?? "")?.[1];
  const given = await sha256Hex(presented ?? "");
  const secret = env[secretName(app)];
  const wanted = (typeof secret === "string" ? secret.split(",") : [])
    .map((hash) => hash.trim().toLowerCase())
    .filter((hash) => /^[0-9a-f]{64}$/.test(hash));
  let matched = false;
  for (const hash of wanted.length ? wanted : [NOBODY]) {
    matched = sameDigest(given, hash) || matched;
  }
  return matched && presented !== undefined && wanted.length > 0;
}

/**
 * A `Range` header against a file of `size` bytes: the bytes to send,
 * "unsatisfiable", or null to send the whole file (no header, several ranges
 * or a header that means nothing).
 */
export function parseRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const last = Math.min(Number(match[2]), size);
    return last > 0 ? { offset: size - last, length: last } : "unsatisfiable";
  }
  const first = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (match[2] && end < first) return null;
  if (first >= size) return "unsatisfiable";
  return { offset: first, length: Math.min(end, size - 1) - first + 1 };
}

const COMMON = { "cache-control": "private, no-store, no-transform" };

/** The one answer for no key, a wrong key and anything that is not there. */
const notFound = (method: string): Response =>
  new Response(method === "HEAD" ? null : "Not found\n", {
    status: 404,
    headers: { ...COMMON, "content-type": "text/plain; charset=utf-8" },
  });

export async function handle(request: Request, env: Env): Promise<Response> {
  const { method } = request;
  if (method !== "GET" && method !== "HEAD") return notFound(method);
  const path = new URL(request.url).pathname;
  if (path === "/version") {
    const stamp = { version: env.BUILD_VERSION ?? "dev", commit: env.BUILD_COMMIT ?? "dev" };
    return Response.json(stamp, { headers: COMMON });
  }
  const route = ROUTE.exec(path);
  if (!route) return notFound(method);
  const [, app, platform, name] = route as unknown as [string, string, string, string];
  const allowed = await hasKey(env, app, request.headers.get("authorization"));
  if (!allowed || !isServed(app, platform, name)) return notFound(method);

  const key = `${app}/${platform}/${name}`;
  const found = await env.FEED.head(key);
  if (!found) return notFound(method);
  const headers: Record<string, string> = {
    ...COMMON,
    // Never compressed on the way: a reader checks these exact bytes.
    "content-type": "application/octet-stream",
    "accept-ranges": "bytes",
    etag: found.httpEtag,
  };
  if (method === "HEAD") {
    return new Response(null, { headers: { ...headers, "content-length": String(found.size) } });
  }
  const condition = request.headers.get("if-range");
  const range =
    condition && condition !== found.httpEtag
      ? null
      : parseRange(request.headers.get("range"), found.size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...headers, "content-range": `bytes */${found.size}` },
    });
  }
  const object = await env.FEED.get(key, range ? { range } : undefined);
  if (!object) return notFound(method);
  headers.etag = object.httpEtag;
  headers["content-length"] = String(range ? range.length : object.size);
  if (range) {
    headers["content-range"] =
      `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`;
  }
  return new Response(object.body, { status: range ? 206 : 200, headers });
}
