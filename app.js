import git from "isomorphic-git";
import http from "isomorphic-git/http/web";
import { createHostFs } from "./lib/hostFs.js";

const $ = id => document.getElementById(id);

const el = {
  status: $("status"),
  hostHint: $("host-hint"),
  targetLabel: $("target-label"),
  targetSelect: $("target-select"),
  secretSelect: $("secret-select"),
  cloneUrl: $("clone-url"),
  cloneName: $("clone-name"),
  cloneShallow: $("clone-shallow"),
  remoteUrl: $("remote-url"),
  commitMsg: $("commit-msg"),
  out: $("out"),
};

/** @type {string | null} */
let targetId = null;
/** @type {ReturnType<typeof createHostFs> | null} */
let fs = null;

function setStatus(msg, kind = "") {
  el.status.textContent = msg || "";
  el.status.className = `status${kind ? ` ${kind}` : ""}`;
}

function setOut(text) {
  el.out.textContent = text || "";
}

function corsHint(err) {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    /Failed to fetch|NetworkError|CORS|TypeError/i.test(msg) ||
    err?.name === "TypeError"
  ) {
    return `${msg}\n\n（瀏覽器直連 forge；若 CORS 阻擋，請確認 GitHub／GitLab 可用，或改用較新的 Smart HTTP URL。本場不提供站內 git proxy。）`;
  }
  return msg;
}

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
    throw err;
  }
  return data;
}

function repoNameFromUrl(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    let name = parts[parts.length - 1] || "repo";
    if (name.endsWith(".git")) name = name.slice(0, -4);
    return name || "repo";
  } catch {
    return "repo";
  }
}

function bindTarget(id, label) {
  targetId = id;
  fs = id ? createHostFs(id) : null;
  el.targetLabel.textContent = label || id || "未選沙盒";
  if (id) {
    const opt = [...el.targetSelect.options].find(o => o.value === id);
    if (opt) el.targetSelect.value = id;
  }
}

async function refreshHealth() {
  const health = await api("/api/health");
  el.hostHint.hidden = health.host;
  if (!health.host) {
    el.hostHint.hidden = false;
    el.hostHint.textContent =
      "尚未取得 env.HOST。請在準入對話同意 sandbox:create、sandbox:edit、secrets:get；拒絕 secrets:get 仍可開本 SAM，但私有 repo／push 需要 PAT。";
  } else if (
    Array.isArray(health.admittedScopes) &&
    health.admittedScopes.length &&
    !health.admittedScopes.includes("sandbox:create")
  ) {
    el.hostHint.hidden = false;
    el.hostHint.textContent =
      "已有 HOST 子集，但可能未準入 sandbox:create——無法 clone 成新沙盒。";
  } else {
    el.hostHint.hidden = true;
  }

  const preferred = ["GITHUB_PAT", "GITLAB_PAT"];
  const names = health.secretNames || [];
  el.secretSelect.innerHTML =
    `<option value="">（公開 repo 可留空）</option>` +
    [...new Set([...preferred.filter(n => names.includes(n)), ...names])]
      .map(n => `<option value="${n}">${n}</option>`)
      .join("");

  if (health.host) {
    try {
      const { projects } = await api("/api/projects");
      const cur = el.targetSelect.value;
      el.targetSelect.innerHTML =
        `<option value="">（選擇或從遠端 clone）</option>` +
        (projects || [])
          .map(
            p =>
              `<option value="${p.id}">${p.name || p.id} (${p.id.slice(0, 8)}…)</option>`
          )
          .join("");
      if (cur) el.targetSelect.value = cur;
    } catch (e) {
      /* list may fail without sandbox:list／edit */
      console.warn(e);
    }
  }
  return health;
}

async function onAuth(secretName) {
  if (!secretName) return undefined;
  const { value } = await api("/api/secrets/get", {
    method: "POST",
    body: JSON.stringify({ name: secretName }),
  });
  return {
    username: secretName.toLowerCase().includes("gitlab")
      ? "oauth2"
      : "x-access-token",
    password: value,
  };
}

function requireFs() {
  if (!fs || !targetId) {
    throw Object.assign(new Error("請先選擇或 clone 目標沙盒"), {
      code: "no_target",
    });
  }
  return { fs, dir: "/", sandboxId: targetId };
}

async function doClone() {
  const url = el.cloneUrl.value.trim();
  if (!url) {
    setStatus("請填 Repo URL", "err");
    return;
  }
  const name = el.cloneName.value.trim() || repoNameFromUrl(url);
  setStatus("建立沙盒…");
  const { project } = await api("/api/create", {
    method: "POST",
    body: JSON.stringify({ name, inWorkingSet: true }),
  });
  bindTarget(project.id, project.name);
  const secretName = el.secretSelect.value;
  setStatus("Clone 中…（直連遠端）");
  try {
    await git.clone({
      fs: createHostFs(project.id),
      http,
      dir: "/",
      url,
      singleBranch: true,
      depth: el.cloneShallow.checked ? 1 : undefined,
      onAuth: async () => onAuth(secretName),
    });
    el.remoteUrl.value = url;
    setStatus(`Clone 完成 → ${project.name}`, "ok");
    setOut(`sandbox: ${project.id}\nremote: ${url}\n.git 已寫入沙盒樹。`);
    await refreshHealth();
  } catch (e) {
    setStatus(corsHint(e), "err");
    setOut(String(e?.stack || e));
  }
}

async function doInit() {
  const { fs: gfs, dir } = requireFs();
  await git.init({ fs: gfs, dir });
  setStatus("git init 完成", "ok");
  setOut("Initialized empty git repository.");
}

async function doSetRemote() {
  const { fs: gfs, dir } = requireFs();
  const url = el.remoteUrl.value.trim();
  if (!url) {
    setStatus("請填 remote URL", "err");
    return;
  }
  try {
    await git.deleteRemote({ fs: gfs, dir, remote: "origin" });
  } catch {
    /* no origin yet */
  }
  await git.addRemote({ fs: gfs, dir, remote: "origin", url });
  setStatus("已設定 origin", "ok");
  setOut(`origin → ${url}`);
}

async function doStatus() {
  const { fs: gfs, dir } = requireFs();
  const matrix = await git.statusMatrix({ fs: gfs, dir });
  const lines = matrix
    .filter(([, head, work, stage]) => !(head === 1 && work === 1 && stage === 1))
    .map(([file, head, work, stage]) => {
      let flag = "??";
      if (head === 1 && work === 2) flag = " M";
      if (head === 0 && work === 2) flag = "??";
      if (head === 1 && work === 0) flag = " D";
      if (stage === 2 || stage === 3) flag = flag.trim() ? `A ${file}` : `A  ${file}`;
      return `${flag} ${file}  (H${head} W${work} S${stage})`;
    });
  setStatus(`status：${lines.length} 變更`, "ok");
  setOut(lines.length ? lines.join("\n") : "（工作區乾淨）");
}

async function doLog() {
  const { fs: gfs, dir } = requireFs();
  const commits = await git.log({ fs: gfs, dir, depth: 20 });
  const text = commits
    .map(
      c =>
        `${c.oid.slice(0, 7)} ${c.commit.author.name}  ${c.commit.message.split("\n")[0]}`
    )
    .join("\n");
  setStatus(`log：${commits.length} 筆`, "ok");
  setOut(text || "（尚無 commit）");
}

async function doCommit() {
  const { fs: gfs, dir } = requireFs();
  const message = el.commitMsg.value.trim() || "Update";
  const matrix = await git.statusMatrix({ fs: gfs, dir });
  for (const [file, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 0) {
      await git.remove({ fs: gfs, dir, filepath: file });
    } else if (workdir === 2 || stage !== 1) {
      await git.add({ fs: gfs, dir, filepath: file });
    }
  }
  const sha = await git.commit({
    fs: gfs,
    dir,
    message,
    author: {
      name: "Playgrounds Git",
      email: "git@play.samkuo.me",
    },
  });
  setStatus(`commit ${sha.slice(0, 7)}`, "ok");
  setOut(sha);
  el.commitMsg.value = "";
}

async function doPull() {
  const { fs: gfs, dir } = requireFs();
  const secretName = el.secretSelect.value;
  setStatus("pull…");
  try {
    await git.pull({
      fs: gfs,
      http,
      dir,
      remote: "origin",
      singleBranch: true,
      author: {
        name: "Playgrounds Git",
        email: "git@play.samkuo.me",
      },
      onAuth: async () => onAuth(secretName),
    });
    setStatus("pull 完成", "ok");
    await doLog();
  } catch (e) {
    setStatus(corsHint(e), "err");
    setOut(String(e?.stack || e));
  }
}

async function doPush() {
  const { fs: gfs, dir } = requireFs();
  const secretName = el.secretSelect.value;
  if (!secretName) {
    setStatus("push 私有／多數托管需要 PAT（選密鑰名）", "err");
  }
  setStatus("push…");
  try {
    const r = await git.push({
      fs: gfs,
      http,
      dir,
      remote: "origin",
      onAuth: async () => onAuth(secretName),
    });
    setStatus("push 完成", "ok");
    setOut(JSON.stringify(r ?? { ok: true }, null, 2));
  } catch (e) {
    setStatus(corsHint(e), "err");
    setOut(String(e?.stack || e));
  }
}

function wire() {
  $("btn-refresh").addEventListener("click", () => {
    refreshHealth()
      .then(() => setStatus("已重新整理", "ok"))
      .catch(e => setStatus(e.message, "err"));
  });
  $("btn-use-target").addEventListener("click", () => {
    const id = el.targetSelect.value;
    if (!id) {
      setStatus("請先選擇沙盒", "err");
      return;
    }
    const label = el.targetSelect.selectedOptions[0]?.textContent || id;
    bindTarget(id, label);
    setStatus(`目標 → ${label}`, "ok");
  });
  $("btn-clone").addEventListener("click", () => {
    doClone().catch(e => setStatus(corsHint(e), "err"));
  });
  $("btn-init").addEventListener("click", () => {
    doInit().catch(e => setStatus(e.message, "err"));
  });
  $("btn-set-remote").addEventListener("click", () => {
    doSetRemote().catch(e => setStatus(e.message, "err"));
  });
  $("btn-status").addEventListener("click", () => {
    doStatus().catch(e => setStatus(e.message, "err"));
  });
  $("btn-log").addEventListener("click", () => {
    doLog().catch(e => setStatus(e.message, "err"));
  });
  $("btn-commit").addEventListener("click", () => {
    doCommit().catch(e => setStatus(e.message, "err"));
  });
  $("btn-pull").addEventListener("click", () => {
    doPull().catch(e => setStatus(corsHint(e), "err"));
  });
  $("btn-push").addEventListener("click", () => {
    doPush().catch(e => setStatus(corsHint(e), "err"));
  });
}

wire();
refreshHealth()
  .then(() => setStatus("就緒"))
  .catch(e => setStatus(e.message, "err"));
