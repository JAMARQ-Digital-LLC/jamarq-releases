// The feed in its R2 bucket, over R2's S3 API with the bucket's write key.
// Signing is AWS Signature Version 4. Nothing here prints a credential.

import { createHash, createHmac } from "node:crypto";
import { checkKey } from "./store-dir.mjs";

const hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hmac = (key, text) => createHmac("sha256", key).update(text).digest();
const encode = (text) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** The headers that sign one request. */
export function signRequest({
  method,
  url,
  headers = {},
  body = "",
  accessKeyId,
  secretAccessKey,
  region,
  date,
}) {
  const stamp = date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const all = {
    ...headers,
    host: url.host,
    "x-amz-content-sha256": hex(body),
    "x-amz-date": stamp,
  };
  const names = Object.keys(all)
    .map((name) => name.toLowerCase())
    .sort();
  const values = Object.fromEntries(
    Object.entries(all).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const query = [...url.searchParams]
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .sort()
    .join("&");
  const canonical = [
    method,
    url.pathname,
    query,
    ...names.map((name) => `${name}:${String(values[name]).trim()}`),
    "",
    names.join(";"),
    values["x-amz-content-sha256"],
  ].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, hex(canonical)].join("\n");
  const signingKey = [day, region, "s3", "aws4_request"].reduce(hmac, `AWS4${secretAccessKey}`);
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  delete all.host;
  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

export function r2Store({
  endpoint,
  bucket,
  accessKeyId,
  secretAccessKey,
  fetch = globalThis.fetch,
}) {
  const base = new URL(endpoint);
  const send = async (method, path, { query = {}, body } = {}) => {
    const url = new URL(`/${bucket}${path}`, base);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const headers = signRequest({
      method,
      url,
      body: body ?? "",
      accessKeyId,
      secretAccessKey,
      region: "auto",
      date: new Date(),
    });
    return fetch(url, { method, headers, body, redirect: "error" });
  };
  const objectPath = (key) => `/${checkKey(key).split("/").map(encode).join("/")}`;
  const expect = (response, what) => {
    if (!response.ok) throw new Error(`R2 answered ${response.status} to ${what}`);
  };
  return {
    describe: `the R2 bucket ${bucket}`,
    async get(key) {
      const response = await send("GET", objectPath(key));
      if (response.status === 404) return null;
      expect(response, `reading ${key}`);
      return Buffer.from(await response.arrayBuffer());
    },
    async put(key, bytes) {
      expect(await send("PUT", objectPath(key), { body: bytes }), `writing ${key}`);
    },
    async delete(key) {
      expect(await send("DELETE", objectPath(key)), `deleting ${key}`);
    },
    async list(prefix) {
      checkKey(prefix.slice(0, -1));
      const keys = [];
      let token;
      do {
        const query = {
          "list-type": "2",
          prefix,
          ...(token ? { "continuation-token": token } : {}),
        };
        const response = await send("GET", "", { query });
        expect(response, `listing ${prefix}`);
        const xml = await response.text();
        keys.push(...[...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((match) => match[1]));
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
          ? /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1]
          : undefined;
      } while (token);
      return keys;
    },
  };
}
