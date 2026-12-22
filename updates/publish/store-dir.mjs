// The feed as a folder, for tests and trials.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function checkKey(key) {
  if (
    !/^[A-Za-z0-9._\/-]+$/.test(key) ||
    key.split("/").some((part) => part === "" || /^\.+$/.test(part))
  ) {
    throw new Error(`not a feed key: ${key}`);
  }
  return key;
}

export function dirStore(root) {
  const path = (key) => join(root, ...checkKey(key).split("/"));
  return {
    describe: `the folder ${root}`,
    async get(key) {
      try {
        return readFileSync(path(key));
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async put(key, bytes) {
      mkdirSync(dirname(path(key)), { recursive: true });
      writeFileSync(`${path(key)}.writing`, bytes);
      renameSync(`${path(key)}.writing`, path(key));
    },
    async delete(key) {
      rmSync(path(key), { force: true });
    },
    /** The keys under `prefix`, which ends in "/". */
    async list(prefix) {
      try {
        return readdirSync(path(prefix.slice(0, -1)), { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => `${prefix}${entry.name}`);
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
    },
  };
}
