/**
 * isomorphic-git fs adapter over pg-git /api/fs → env.HOST.
 */

const CHUNK = 24 * 1024 * 1024; // under HOST 32 MiB single-write cap

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || res.statusText || "api error");
    err.code = data.code || "error";
    err.status = res.status;
    throw err;
  }
  return data;
}

function join(dir, name) {
  if (!dir || dir === "/") return name.replace(/^\//, "");
  return `${dir.replace(/\/$/, "")}/${name.replace(/^\//, "")}`;
}

function bytesToBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(String(b64 || "").replace(/\s+/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * @param {string} sandboxId
 * @returns {import('isomorphic-git').PromiseFsClient}
 */
export function createHostFs(sandboxId) {
  const sid = sandboxId;

  return {
    promises: {
      async readFile(filepath, options = {}) {
        const encoding = options?.encoding;
        const data = await api(
          `/api/fs/read?sandboxId=${encodeURIComponent(sid)}&path=${encodeURIComponent(filepath)}`
        );
        if (data.encoding === "base64") {
          const bytes = base64ToBytes(data.content);
          return encoding === "utf8" ? new TextDecoder().decode(bytes) : bytes;
        }
        // isomorphic-git usually omits encoding and expects Uint8Array
        if (encoding === "utf8") return data.content;
        return new TextEncoder().encode(data.content);
      },

      async writeFile(filepath, data) {
        const bytes =
          typeof data === "string"
            ? new TextEncoder().encode(data)
            : data instanceof Uint8Array
              ? data
              : new Uint8Array(data);
        if (bytes.byteLength <= CHUNK) {
          await api("/api/fs/write", {
            method: "PUT",
            body: JSON.stringify({
              sandboxId: sid,
              path: filepath,
              encoding: "base64",
              content: bytesToBase64(bytes),
            }),
          });
          return;
        }
        let offset = 0;
        let append = false;
        while (offset < bytes.byteLength) {
          const slice = bytes.subarray(offset, offset + CHUNK);
          await api("/api/fs/write", {
            method: "PUT",
            body: JSON.stringify({
              sandboxId: sid,
              path: filepath,
              encoding: "base64",
              content: bytesToBase64(slice),
              append,
            }),
          });
          append = true;
          offset += slice.byteLength;
        }
      },

      async unlink(filepath) {
        await api(
          `/api/fs/remove?sandboxId=${encodeURIComponent(sid)}&path=${encodeURIComponent(filepath)}`,
          { method: "DELETE" }
        );
      },

      async readdir(filepath) {
        const prefix =
          !filepath || filepath === "/" || filepath === "."
            ? ""
            : filepath.replace(/\/$/, "");
        const listing = await api(
          `/api/fs/list?sandboxId=${encodeURIComponent(sid)}&prefix=${encodeURIComponent(prefix)}&depth=1`
        );
        const names = new Set();
        for (const ent of listing.entries || []) {
          let rel = ent.path;
          if (prefix) {
            if (rel === prefix) continue;
            if (!rel.startsWith(`${prefix}/`)) continue;
            rel = rel.slice(prefix.length + 1);
          }
          const name = rel.split("/")[0];
          if (name) names.add(name);
        }
        return [...names].sort((a, b) => a.localeCompare(b, "en"));
      },

      async mkdir(filepath) {
        await api("/api/fs/mkdir", {
          method: "POST",
          body: JSON.stringify({ sandboxId: sid, path: filepath }),
        });
      },

      async rmdir(filepath) {
        await api(
          `/api/fs/remove?sandboxId=${encodeURIComponent(sid)}&path=${encodeURIComponent(filepath)}`,
          { method: "DELETE" }
        );
      },

      async stat(filepath) {
        const data = await api(
          `/api/fs/stat?sandboxId=${encodeURIComponent(sid)}&path=${encodeURIComponent(filepath)}`
        );
        if (!data.type) {
          const err = new Error(`ENOENT: ${filepath}`);
          err.code = "ENOENT";
          throw err;
        }
        const isFile = data.type === "file";
        return {
          type: data.type,
          mode: isFile ? 0o100644 : 0o040755,
          size: 0,
          ino: 0,
          mtimeMs: Date.now(),
          isFile: () => isFile,
          isDirectory: () => !isFile,
          isSymbolicLink: () => false,
        };
      },

      async lstat(filepath) {
        return this.stat(filepath);
      },

      async readlink() {
        const err = new Error("EINVAL: not a symlink");
        err.code = "EINVAL";
        throw err;
      },

      async symlink() {
        const err = new Error("EPERM: symlink not supported");
        err.code = "EPERM";
        throw err;
      },

      async chmod() {
        /* no-op */
      },
    },
  };
}

export { join };
