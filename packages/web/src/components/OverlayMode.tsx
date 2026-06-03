/**
 * OverlayMode — transparent overlay for the webclient.
 * Receives viewport transforms via postMessage, detects the focused passive node,
 * and shows PoB impact stats for it.
 */
import { useState, useEffect, useRef, useCallback } from "react";
import { CalcClient } from "@/worker/calc-client";
import { processTree } from "@/components/PassiveTree/tree-processor";
import type { TreeData, ProcessedNode } from "@/components/PassiveTree/tree-types";
import type { NodeImpact } from "@/worker/calc-api";
import { parseBuildXml } from "@/worker/build-decoder";

// Game resolution: focused node sits at screen center
const FOCUS_X = 960;
const FOCUS_Y = 481;
const NODE_SNAP_DIST_SQ = 50 * 50; // tree units squared

// Node sizes in tree coordinate units (from PassiveTree)
const FRAME_SIZE: Record<string, number> = {
  normal: 108, notable: 160, keystone: 240, jewel: 152,
  mastery: 108, classStart: 2, ascendancyStart: 100,
};

const TOKEN_KEY = "poe-token";
const REFRESH_KEY = "poe-refresh-token";
const EXPIRY_KEY = "poe-token-expiry";
const PCT_STATS = new Set([
  "CritChance", "CritMultiplier", "BlockChance", "SpellBlockChance",
  "SpellSuppressionChance", "BleedChance", "FreezeChance", "IgniteChance", "ShockChance",
  "MeleeAvoidChance", "SpellAvoidChance", "ProjectileAvoidChance",
  "FireResist", "ColdResist", "LightningResist", "ChaosResist",
]);

function fmt(v: number): string {
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  if (v % 1 !== 0) return v.toFixed(1);
  return String(Math.round(v));
}

interface SpatialNode {
  hash: number;
  x: number;
  y: number;
  node: ProcessedNode;
}

interface CharEntry {
  name: string;
  class: string;
  level: number;
  league: string;
}

type Phase = "token" | "importing" | "active";


export function OverlayMode() {
  const [phase, setPhase] = useState<Phase>("token");
  const [status, setStatus] = useState("Initializing engine...");

  // Focused node display
  const [focusedNode, setFocusedNode] = useState<ProcessedNode | null>(null);
  const [nodeAllocated, setNodeAllocated] = useState(false);
  const [impact, setImpact] = useState<NodeImpact | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);

  // Refs (mutable state for hot path)
  const calcRef = useRef<CalcClient | null>(null);
  const spatialRef = useRef<SpatialNode[]>([]);
  const allocatedRef = useRef<Set<number>>(new Set());
  const focusedHashRef = useRef(0);
  const impactCache = useRef<Map<number, NodeImpact>>(new Map());
  const engineReady = useRef(false);
  const buildLoaded = useRef(false);
  const tokenResolved = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const nodeByHash = useRef<Map<number, ProcessedNode>>(new Map());
  const nodeById = useRef<Map<string, ProcessedNode>>(new Map());
  const viewportRef = useRef({ tx: 0, ty: 0, scale: 0 });
  const activeImpactRef = useRef<{ impact: NodeImpact; isAlloc: boolean } | null>(null);
  const charParamRef = useRef(new URLSearchParams(window.location.search).get("char") || "");

  // Transparent background + pointer-events management
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    return () => {
      document.documentElement.style.background = "";
      document.body.style.background = "";
    };
  }, []);

  // Listen for commands from parent (relayed via inject.js)
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (!e.data) return;
      // Token restore from parent localStorage
      if (e.data.type === "pob-token-restore" && e.data.token && !tokenResolved.current) {
        tokenResolved.current = true;
        try {
          const data = JSON.parse(atob(e.data.token));
          if (data.t) {
            localStorage.setItem(TOKEN_KEY, data.t);
            if (data.r) localStorage.setItem(REFRESH_KEY, data.r);
            if (data.e) localStorage.setItem(EXPIRY_KEY, String(data.e));
            // Tell parent we have a token
            return;
          }
        } catch {}
        window.parent.postMessage({ type: "pob-token-need" }, "*");
      }
      // Set token (from inject.js UI)
      if (e.data.type === "pob-set-token" && e.data.raw) {
        try {
          const data = JSON.parse(atob(e.data.raw));
          if (data.t) {
            localStorage.setItem(TOKEN_KEY, data.t);
            if (data.r) localStorage.setItem(REFRESH_KEY, data.r);
            if (data.e) localStorage.setItem(EXPIRY_KEY, String(data.e));
          }
        } catch {}
      }
      // Fetch characters
      if (e.data.type === "pob-fetch-chars") {
        const token = localStorage.getItem(TOKEN_KEY);
        if (!token) {
          window.parent.postMessage({ type: "pob-token-need" }, "*");
          return;
        }
        fetch("/poe-api/character/poe2", { headers: { Authorization: `Bearer ${token}` } })
          .then(r => { if (!r.ok) throw new Error(`API ${r.status}`); return r.json(); })
          .then(data => {
            const chars = (data.characters || [])
              .map((c: any) => ({ name: c.name, class: c.class, level: c.level, league: c.league }))
              .sort((a: CharEntry, b: CharEntry) => b.level - a.level);
            window.parent.postMessage({ type: "pob-chars-result", chars }, "*");
          })
          .catch(e => {
            window.parent.postMessage({ type: "pob-import-error", error: e.message }, "*");
          });
      }
      // Import character
      if (e.data.type === "pob-import-char" && e.data.name) {
        doImport(e.data.name);
      }
      // Character name update (from OCR)
      if (e.data.type === "pob-char" && e.data.char) {
        // Will be handled after chars are loaded
        charParamRef.current = e.data.char;
      }
    }
    window.addEventListener("message", onMessage);

    // Check local storage
    if (localStorage.getItem(TOKEN_KEY)) {
      tokenResolved.current = true;
    } else if (window.parent !== window) {
      window.parent.postMessage({ type: "pob-token-need" }, "*");
    }

    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Init engine + load tree (once)
  useEffect(() => {
    const client = new CalcClient();
    calcRef.current = client;

    Promise.all([
      client.init().then((ok) => {
        if (!ok) throw new Error("Engine init failed");
        engineReady.current = true;
      }),
      fetch("/data/tree.json")
        .then((r) => r.json())
        .then((data: TreeData) => {
          const { nodes } = processTree(data);
          const spatial: SpatialNode[] = [];
          const byHash = new Map<number, ProcessedNode>();
          const byId = new Map<string, ProcessedNode>();
          for (const [id, n] of nodes) {
            byHash.set(n.hash, n);
            byId.set(id, n);
            if (n.type === "classStart" || n.type === "ascendancyStart" || n.type === "mastery") continue;
            if (n.ascendancy) continue; // skip ascendancy nodes
            spatial.push({ hash: n.hash, x: n.x, y: n.y, node: n });
          }
          spatialRef.current = spatial;
          nodeByHash.current = byHash;
          nodeById.current = byId;
        }),
    ])
      .then(() => setStatus("Ready"))
      .catch((e) => setStatus(`Error: ${e.message}`));

    return () => client.terminate();
  }, []);

  // Import character into engine (called via postMessage from inject.js)
  const doImport = useCallback(async (name: string) => {
    setPhase("importing");
    setStatus(`Importing ${name}...`);
    window.parent.postMessage({ type: "pob-import-status", status: `Importing ${name}...` }, "*");

    try {
      const token = localStorage.getItem(TOKEN_KEY);
      if (!token) throw new Error("No token");
      const client = calcRef.current;
      if (!client) throw new Error("Engine not ready");

      while (!engineReady.current) await new Promise((r) => setTimeout(r, 100));

      const res = await fetch(`/poe-api/character/poe2/${encodeURIComponent(name)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`API ${res.status}`);
      const data = await res.json();

      window.parent.postMessage({ type: "pob-import-status", status: "Processing build..." }, "*");
      const result = await client.importCharacter(JSON.stringify(data.character));
      if (result.error) throw new Error(result.error);

      const xml = result.code;
      const parsed = parseBuildXml(xml);

      window.parent.postMessage({ type: "pob-import-status", status: "Loading build..." }, "*");
      const load = await client.loadBuild(parsed.rawXml);
      if (!load.success) throw new Error(load.error || "Load failed");

      if (load.allocatedNodes) {
        allocatedRef.current = new Set(load.allocatedNodes);
      }

      window.parent.postMessage({ type: "pob-import-status", status: "Selecting skill..." }, "*");
      const skills = await client.getSkills();

      impactCache.current.clear();
      buildLoaded.current = true;
      setPhase("active");
      const skillName = skills.mainSocketGroup
        ? skills.groups?.[skills.mainSocketGroup - 1]?.label || "skill"
        : "skill";
      setStatus(`${name} — ${skillName}`);
      window.parent.postMessage({ type: "pob-import-done", name, skill: skillName }, "*");
    } catch (e: any) {
      setStatus("");
      setPhase("token");
      window.parent.postMessage({ type: "pob-import-error", error: e.message }, "*");
    }
  }, []);

  // Draw path highlighting on canvas
  function drawPath(imp: NodeImpact | null, isAlloc: boolean, save = true) {
    if (save) activeImpactRef.current = imp ? { impact: imp, isAlloc } : null;
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext("2d");
    if (!ctx) return;

    // Match canvas pixel size to viewport
    const vw = window.innerWidth, vh = window.innerHeight;
    if (cvs.width !== vw || cvs.height !== vh) {
      cvs.width = vw;
      cvs.height = vh;
    }
    ctx.clearRect(0, 0, vw, vh);

    if (!imp?.pathNodes?.length) return;
    const { tx, ty, scale } = viewportRef.current;
    if (scale <= 0) return;

    // Map game pixels → viewport pixels (object-fit:contain letterboxing)
    const gameW = 1920, gameH = 888;
    const displayScale = Math.min(vw / gameW, vh / gameH);
    const offsetX = (vw - gameW * displayScale) / 2;
    const offsetY = (vh - gameH * displayScale) / 2;

    const pathSet = new Set(imp.pathNodes);
    const byHash = nodeByHash.current;
    const byId = nodeById.current;
    const color = isAlloc ? "rgba(255, 68, 68, " : "rgba(68, 187, 255, ";

    // Convert tree coords → game pixels → viewport pixels
    const toScreen = (x: number, y: number): [number, number] => {
      const gx = x * scale + tx;
      const gy = y * scale + ty;
      return [gx * displayScale + offsetX, gy * displayScale + offsetY];
    };

    // Scale factor for line widths and radii
    const s = scale * displayScale;

    // Pre-compute screen positions and radii
    const screenNodes = new Map<number, { sx: number; sy: number; r: number }>();
    for (const hash of pathSet) {
      const node = byHash.get(hash);
      if (!node) continue;
      const [sx, sy] = toScreen(node.x, node.y);
      const r = ((FRAME_SIZE[node.type] ?? 26) / 2 + 4) * s;
      screenNodes.set(hash, { sx, sy, r });
    }

    // Draw connections — arcs along orbit rings, or straight lines for cross-orbit
    ctx.lineWidth = Math.max(3, 16 * s);
    ctx.lineCap = "round";
    ctx.strokeStyle = color + "0.5)";
    for (const hash of pathSet) {
      const node = byHash.get(hash);
      const a = screenNodes.get(hash);
      if (!node || !a) continue;
      for (const connId of node.connections) {
        const conn = byId.get(connId);
        if (!conn || !pathSet.has(conn.hash)) continue;
        if (conn.hash < hash) continue;
        const b = screenNodes.get(conn.hash);
        if (!b) continue;

        // Check if same orbit (same group center + same orbit radius)
        const sameOrbit = node.orbitRadius > 0
          && node.orbitRadius === conn.orbitRadius
          && Math.abs(node.groupX - conn.groupX) < 1
          && Math.abs(node.groupY - conn.groupY) < 1;

        if (sameOrbit) {
          // Draw arc along the orbit circle
          const [cx, cy] = toScreen(node.groupX, node.groupY);
          const r = node.orbitRadius * s;
          const angA = Math.atan2(a.sy - cy, a.sx - cx);
          const angB = Math.atan2(b.sy - cy, b.sx - cx);
          // Pick the shorter arc
          let diff = angB - angA;
          if (diff > Math.PI) diff -= 2 * Math.PI;
          if (diff < -Math.PI) diff += 2 * Math.PI;
          const ccw = diff < 0;

          // Offset start/end angles by node radius
          const offsetA = a.r / r;
          const offsetB = b.r / r;
          const startAng = ccw ? angA - offsetA : angA + offsetA;
          const endAng = ccw ? angB + offsetB : angB - offsetB;

          ctx.beginPath();
          ctx.arc(cx, cy, r, startAng, endAng, ccw);
          ctx.stroke();
        } else {
          // Straight line, clipped to node edges
          const dx = b.sx - a.sx, dy = b.sy - a.sy;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < a.r + b.r) continue;
          const ux = dx / dist, uy = dy / dist;
          ctx.beginPath();
          ctx.moveTo(a.sx + ux * a.r, a.sy + uy * a.r);
          ctx.lineTo(b.sx - ux * b.r, b.sy - uy * b.r);
          ctx.stroke();
        }
      }
    }

    // Draw node circles
    ctx.lineWidth = Math.max(2, 4 * s);
    ctx.strokeStyle = color + "0.8)";
    for (const [, sn] of screenNodes) {
      ctx.beginPath();
      ctx.arc(sn.sx, sn.sy, sn.r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Listen for framePresented + pluginData from parent
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (!e.data || e.data.type !== "framePresented") return;
      if (!buildLoaded.current || !e.data.pluginData) return;

      const pd = e.data.pluginData;
      if (pd.byteLength < 12) return;

      const dv = new DataView(pd);
      const tx = dv.getFloat32(0, true);
      const ty = dv.getFloat32(4, true);
      const scale = dv.getFloat32(8, true);
      if (scale <= 0) return;
      viewportRef.current = { tx, ty, scale };

      // Redraw path overlay every frame (viewport may have moved)
      if (activeImpactRef.current) {
        drawPath(activeImpactRef.current.impact, activeImpactRef.current.isAlloc, false);
      }

      const treeX = (FOCUS_X - tx) / scale;
      const treeY = (FOCUS_Y - ty) / scale;

      // Find nearest node
      let bestDist = NODE_SNAP_DIST_SQ;
      let best: ProcessedNode | null = null;
      for (const n of spatialRef.current) {
        const dx = n.x - treeX;
        const dy = n.y - treeY;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = n.node;
        }
      }

      const newHash = best?.hash ?? 0;
      if (newHash === focusedHashRef.current) return;
      focusedHashRef.current = newHash;

      if (!best) {
        setFocusedNode(null);
        setImpact(null);
        setImpactLoading(false);
        drawPath(null, false);
        return;
      }

      const alloc = allocatedRef.current.has(best.hash);
      setFocusedNode(best);
      setNodeAllocated(alloc);

      // Calc impact for both allocated (de-alloc) and unallocated (alloc) nodes
      const cached = impactCache.current.get(best.hash);
      if (cached) {
        setImpact(cached);
        setImpactLoading(false);
        drawPath(cached, alloc);
      } else {
        setImpact(null);
        setImpactLoading(true);
        drawPath(null, alloc);
        const hash = best.hash;
        calcRef.current?.calcNodeImpact(hash, false).then((result) => {
          impactCache.current.set(hash, result);
          if (focusedHashRef.current === hash) {
            setImpact(result);
            setImpactLoading(false);
            drawPath(result, alloc);
          }
        });
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // ── Active overlay ───────────────────────────────────────
  const impactRows = impact
    ? Object.entries(impact.deltas)
        .filter(([, d]) => Math.abs(d.value) > 0.01)
        .sort((a, b) => Math.abs(b[1].value) - Math.abs(a[1].value))
    : [];

  const nameColor = !focusedNode ? "" :
    focusedNode.type === "keystone" ? "text-cyan-300" :
    focusedNode.type === "notable" ? "text-yellow-300" :
    focusedNode.type === "jewel" ? "text-teal-400" :
    "text-gray-200";

  const pathLabel = impact && impact.pathCount > 0
    ? nodeAllocated
      ? `Removing${impact.pathCount > 1 ? ` (${impact.pathCount} nodes)` : ""}`
      : `Allocating${impact.pathCount > 1 ? ` (${impact.pathCount} nodes)` : ""}`
    : null;

  return (
    <>
      <canvas
        ref={canvasRef}
        className="pointer-events-none fixed inset-0 z-40"
        style={{ width: "100%", height: "100%" }}
      />
      {focusedNode && (
        <div className="pointer-events-none fixed left-3 top-3 z-50">
          <div className="min-w-[200px] max-w-[320px] rounded-xl border border-yellow-900/30 bg-[#14120f]/90 px-4 py-3 shadow-2xl backdrop-blur-md">
            <p className={`text-sm font-semibold ${nameColor}`}>{focusedNode.name}</p>
            <p className="mb-1 text-[10px] uppercase tracking-wider text-gray-500">
              {focusedNode.type}
              {pathLabel && <span className={nodeAllocated ? " text-red-400/70" : " text-sky-400/70"}> — {pathLabel}</span>}
            </p>

            {/* Node base stats */}
            {focusedNode.stats.length > 0 && (
              <div className="mb-2 border-t border-white/5 pt-1">
                {focusedNode.stats.map((s, i) => (
                  <p key={i} className="text-[11px] leading-relaxed text-gray-400">{s}</p>
                ))}
              </div>
            )}

            {/* Impact */}
            {impactLoading && (
              <p className="text-xs text-gray-500">Calculating...</p>
            )}
            {impactRows.length > 0 && (
              <div className="border-t border-white/5 pt-1">
                {impactRows.slice(0, 8).map(([stat, delta]) => (
                  <div key={stat} className="flex justify-between py-0.5 text-xs">
                    <span className="text-gray-400">{delta.label}</span>
                    <span className={delta.value > 0 ? "text-green-400" : "text-red-400"}>
                      {delta.value > 0 ? "+" : ""}
                      {fmt(delta.value)}
                      {PCT_STATS.has(stat) ? "%" : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
