/**
 * pg-git → env.HOST（DEC-051 scopes）＋ env.secrets（secrets:get）.
 * Canvas runs isomorphic-git; this module is the HOST FS／create 通道。
 */

const DEFAULT_GITIGNORE = [
  "# Playgrounds / secrets",
  ".env",
  ".env.*",
  "!.env.example",
  "*.pem",
  "*.key",
  "",
  "# Dependencies / build",
  "node_modules/",
  "dist/",
  "build/",
  ".next/",
  "coverage/",
  "",
  "# OS / editor",
  ".DS_Store",
  "Thumbs.db",
  ".idea/",
  ".vscode/",
  "",
].join("\n");

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function error(message, status = 400, code = "bad_request") {
  return json({ error: message, code }, status);
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function apiSubpath(pathname) {
  const marker = "/api";
  const idx = pathname.indexOf(marker);
  if (idx < 0) return pathname || "/";
  return pathname.slice(idx + marker.length) || "/";
}

function requireHost(env) {
  if (!env?.HOST) {
    throw Object.assign(
      new Error(
        "env.HOST 不可用——請準入 sandbox:create／sandbox:edit（與 secrets:get），並確認非僅掛 Tool 而無 HOST"
      ),
      { code: "host_unavailable" }
    );
  }
  return env.HOST;
}

function hostError(e) {
  const code =
    e && typeof e === "object" && "code" in e ? String(e.code) : "error";
  const status =
    code === "not_found"
      ? 404
      : code === "forbidden" ||
          code === "capability_not_granted" ||
          code === "grant_required" ||
          code === "host_unavailable"
        ? 403
        : code === "too_large"
          ? 413
          : code === "conflict"
            ? 409
            : 400;
  return error(e instanceof Error ? e.message : String(e), status, code);
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(String(b64 || "").replace(/\s+/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function listSecretNames(env) {
  const secrets = env?.secrets;
  if (!secrets || typeof secrets !== "object") return [];
  return Object.keys(secrets).sort((a, b) => a.localeCompare(b, "en"));
}

async function getSecretValue(env, name) {
  const binding = env?.secrets?.[name];
  if (!binding || typeof binding.get !== "function") {
    throw Object.assign(
      new Error(
        `密鑰 ${name} 不可用——請準入 secrets:get、unlock 密鑰庫，並確認名稱`
      ),
      { code: "secret_unavailable" }
    );
  }
  return binding.get();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = apiSubpath(url.pathname);
    const method = request.method.toUpperCase();

    try {
      if (path === "/health" && method === "GET") {
        const host = env?.HOST;
        let caps = [];
        let admitted = [];
        let known = [];
        if (host) {
          try {
            caps = await host.capabilities();
          } catch {
            /* ignore */
          }
          try {
            if (typeof host.listAdmittedScopes === "function") {
              admitted = await host.listAdmittedScopes();
            }
            if (typeof host.listKnownScopes === "function") {
              known = await host.listKnownScopes();
            }
          } catch {
            /* ignore */
          }
        }
        const secretNames = await listSecretNames(env);
        return json({
          ok: true,
          name: "pg-git",
          host: Boolean(host),
          compute: Boolean(env?.COMPUTE),
          capabilities: caps,
          admittedScopes: admitted,
          knownScopes: known,
          secretNames,
          defaultGitignore: DEFAULT_GITIGNORE,
        });
      }

      if (path === "/secrets/get" && method === "POST") {
        const body = await readJson(request);
        const name = String(body?.name || "").trim();
        if (!name) return error("需要 name");
        const value = await getSecretValue(env, name);
        return json({ name, value });
      }

      const host = requireHost(env);

      if (path === "/projects" && method === "GET") {
        const list = await host.listProjects();
        return json({ projects: list });
      }

      if (path === "/create" && method === "POST") {
        const body = await readJson(request);
        const name = String(body?.name || "").trim();
        if (!name) return error("需要 name");
        const meta = await host.createProject(name, {
          inWorkingSet: body?.inWorkingSet !== false,
          cloneIntent: "experiment",
        });
        // Seed .gitignore (HOST write; auto-grant applies after create).
        try {
          await host.writeFile(".gitignore", DEFAULT_GITIGNORE, meta.id);
        } catch {
          /* grant／scope 失敗時仍回傳專案；clone 可再寫 */
        }
        return json({ project: meta });
      }

      if (path === "/fs/list" && method === "GET") {
        const sandboxId = url.searchParams.get("sandboxId") || undefined;
        const prefix = url.searchParams.get("prefix") || "";
        if (typeof host.listDir === "function") {
          const listing = await host.listDir({
            sandboxId,
            prefix: prefix || undefined,
            depth: Number(url.searchParams.get("depth") || 1) || 1,
            maxEntries: 2000,
          });
          return json(listing);
        }
        const files = await host.listFiles(sandboxId);
        return json({ entries: files.map(p => ({ path: p, kind: "file" })) });
      }

      if (path === "/fs/read" && method === "GET") {
        const sandboxId = url.searchParams.get("sandboxId") || undefined;
        const filePath = url.searchParams.get("path") || "";
        if (!filePath) return error("需要 path");
        try {
          const text = await host.readFile(filePath, sandboxId);
          return json({
            path: text.path,
            encoding: "utf-8",
            content: text.content,
            hash: text.hash,
          });
        } catch (e) {
          const code =
            e && typeof e === "object" && "code" in e ? String(e.code) : "";
          if (code !== "binary") throw e;
          const bin = await host.readFileBase64(filePath, sandboxId);
          return json({
            path: bin.path,
            encoding: "base64",
            content: bin.base64,
            byteLength: bin.byteLength,
            hash: bin.hash,
          });
        }
      }

      if (path === "/fs/write" && method === "PUT") {
        const body = await readJson(request);
        const sandboxId = body?.sandboxId || undefined;
        const filePath = String(body?.path || "");
        if (!filePath) return error("需要 path");
        const append = Boolean(body?.append);
        if (body?.encoding === "base64") {
          const written = await host.writeFileBase64(
            filePath,
            String(body.content || ""),
            { sandboxId, append }
          );
          return json(written);
        }
        if (append) {
          let prev = "";
          try {
            const cur = await host.readFile(filePath, sandboxId);
            prev = cur.content;
          } catch {
            prev = "";
          }
          const written = await host.writeFile(
            filePath,
            prev + String(body?.content ?? ""),
            sandboxId
          );
          return json(written);
        }
        const written = await host.writeFile(
          filePath,
          String(body?.content ?? ""),
          sandboxId
        );
        return json(written);
      }

      if (path === "/fs/mkdir" && method === "POST") {
        const body = await readJson(request);
        const sandboxId = body?.sandboxId || undefined;
        const filePath = String(body?.path || "");
        if (!filePath) return error("需要 path");
        return json(await host.mkdir(filePath, sandboxId));
      }

      if (path === "/fs/remove" && method === "DELETE") {
        const sandboxId = url.searchParams.get("sandboxId") || undefined;
        const filePath = url.searchParams.get("path") || "";
        if (!filePath) return error("需要 path");
        return json(await host.remove(filePath, sandboxId));
      }

      if (path === "/fs/stat" && method === "GET") {
        const sandboxId = url.searchParams.get("sandboxId") || undefined;
        const filePath = url.searchParams.get("path") || "";
        if (!filePath) return error("需要 path");
        // isomorphic-git: type file|dir|null
        try {
          await host.readFileBase64(filePath, sandboxId);
          return json({ path: filePath, type: "file" });
        } catch (e) {
          const code =
            e && typeof e === "object" && "code" in e ? String(e.code) : "";
          if (code === "not_found") {
            // directory? listDir prefix
            try {
              const listing = await host.listDir({
                sandboxId,
                prefix: filePath,
                depth: 1,
                maxEntries: 1,
              });
              const hit = (listing.entries || []).some(
                ent =>
                  ent.path === filePath ||
                  ent.path.startsWith(
                    filePath.endsWith("/") ? filePath : `${filePath}/`
                  )
              );
              if (hit || listing.truncated) {
                return json({ path: filePath, type: "dir" });
              }
            } catch {
              /* fallthrough */
            }
            return json({ path: filePath, type: null });
          }
          // binary／text both count as file when readFileBase64 worked path;
          // readFile may throw binary — treat as file
          if (code === "binary") {
            return json({ path: filePath, type: "file" });
          }
          throw e;
        }
      }

      // helpers exported for debugging
      if (path === "/util/b64" && method === "POST") {
        const body = await readJson(request);
        if (body?.op === "encode") {
          const bytes = new TextEncoder().encode(String(body.text || ""));
          return json({ base64: bytesToBase64(bytes) });
        }
        if (body?.op === "decode") {
          const bytes = base64ToBytes(body.base64);
          return json({ text: new TextDecoder().decode(bytes) });
        }
        return error("未知 op");
      }

      return error("找不到路由", 404, "not_found");
    } catch (e) {
      return hostError(e);
    }
  },
};
