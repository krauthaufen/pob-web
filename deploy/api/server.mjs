/**
 * Snapshot API — stores named build snapshots per PoE account + character.
 * Auth: verifies PoE OAuth tokens via the GGG profile endpoint.
 * Storage: one JSON file per account on disk.
 */

import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || "/app/data";

// Token → account cache (10 min TTL)
const tokenCache = new Map();
const CACHE_TTL = 10 * 60 * 1000;

async function resolveAccount(token, accountHeader) {
  if (!accountHeader) return null;

  const cached = tokenCache.get(token);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.account;

  // Verify token is valid by calling the PoE2 character list endpoint
  const res = await fetch("https://api.pathofexile.com/character/poe2", {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": "OAuth pobweb/1.0 (contact: pob@awx.at)",
    },
  });
  if (!res.ok) return null;

  // Token is valid — trust the client-provided account name for storage
  const account = accountHeader.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  tokenCache.set(token, { account, ts: Date.now() });
  return account;
}

/** Sanitize account name for filesystem use. */
function safeFilename(name) {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
}

/** Read all snapshots for an account. Returns { charName: { snapName: { code, savedAt } } } */
async function readSnapshots(account) {
  const file = join(DATA_DIR, `${safeFilename(account)}.json`);
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return {};
  }
}

/** Write all snapshots for an account. */
async function writeSnapshots(account, data) {
  await mkdir(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, `${safeFilename(account)}.json`);
  await writeFile(file, JSON.stringify(data, null, 2));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString()));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

async function handleRequest(req, res) {
  console.log(`${req.method} ${req.url}`);
  // Auth
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return json(res, 401, { error: "Unauthorized" });

  const account = await resolveAccount(auth.slice(7), req.headers["x-poe-account"]);
  if (!account) return json(res, 401, { error: "Invalid token" });

  const url = new URL(req.url, "http://localhost");
  const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
  // Expected paths: snapshots | snapshots/:char | snapshots/:char/:name

  if (parts[0] !== "snapshots") return json(res, 404, { error: "Not found" });

  // GET /snapshots — list all
  if (req.method === "GET" && parts.length === 1) {
    const data = await readSnapshots(account);
    return json(res, 200, data);
  }

  // PUT /snapshots/:char/:name — save
  if (req.method === "PUT" && parts.length === 3) {
    const [, charName, snapName] = parts.map(decodeURIComponent);
    const body = await parseBody(req);
    if (!body.code || typeof body.code !== "string") {
      return json(res, 400, { error: "Missing code" });
    }

    const data = await readSnapshots(account);
    if (!data[charName]) data[charName] = {};
    data[charName][snapName] = {
      code: body.code,
      savedAt: Date.now(),
    };
    await writeSnapshots(account, data);
    return json(res, 200, { ok: true });
  }

  // DELETE /snapshots/:char/:name — delete
  if (req.method === "DELETE" && parts.length === 3) {
    const [, charName, snapName] = parts.map(decodeURIComponent);
    const data = await readSnapshots(account);
    if (data[charName]) {
      delete data[charName][snapName];
      if (Object.keys(data[charName]).length === 0) delete data[charName];
      await writeSnapshots(account, data);
    }
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: "Not found" });
}

createServer(async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch (e) {
    console.error(e);
    json(res, 500, { error: "Internal error" });
  }
}).listen(PORT, () => console.log(`Snapshot API on :${PORT}`));
