import { useState, useCallback, useEffect, useMemo } from "react";
import { useAuthStore } from "@/store/auth-store";
import { useBuildStore } from "@/store/build-store";
import {
  decodeBuildCode,
  parseBuildXml,
  parsePoeNinjaUrl,
  fetchPoeNinjaBuild,
} from "@/worker/build-decoder";
import { startLogin, handleCallback, getToken, isLoggedIn, logout } from "@/utils/poe-auth";
import { fetchCharacterList, type PoeCharacterEntry } from "@/utils/poe-api";
import { listSnapshots, deleteSnapshot, type SnapshotMap } from "@/utils/snapshot-api";
import type { CalcClient } from "@/worker/calc-client";

const WIKI_API = "https://www.poe2wiki.net/w/api.php";
const PORTRAIT_CACHE_KEY = "pob-portrait-cache";

// In-memory + localStorage cache for portrait URLs
const portraitCache = new Map<string, string>();
try {
  const stored = localStorage.getItem(PORTRAIT_CACHE_KEY);
  if (stored) {
    for (const [k, v] of Object.entries(JSON.parse(stored))) {
      portraitCache.set(k, v as string);
    }
  }
} catch {}

function persistPortraitCache() {
  try {
    localStorage.setItem(PORTRAIT_CACHE_KEY, JSON.stringify(Object.fromEntries(portraitCache)));
  } catch {}
}

/** Resolve portrait URLs from poe2wiki for a list of class/ascendancy display names. */
async function resolvePortraits(names: string[]): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const toQuery: string[] = [];

  for (const name of names) {
    const title = `File:${name} portrait.png`;
    if (portraitCache.has(title)) {
      result[name] = portraitCache.get(title)!;
    } else {
      toQuery.push(title);
    }
  }

  if (toQuery.length === 0) return result;

  // MediaWiki allows up to 50 titles per query
  for (let i = 0; i < toQuery.length; i += 50) {
    const batch = toQuery.slice(i, i + 50);
    const params = new URLSearchParams({
      action: "query",
      titles: batch.join("|"),
      prop: "imageinfo",
      iiprop: "url",
      format: "json",
      origin: "*",
    });
    try {
      const resp = await fetch(`${WIKI_API}?${params}`);
      if (!resp.ok) continue;
      const data = await resp.json();
      const pages = data?.query?.pages;
      if (!pages) continue;
      for (const page of Object.values(pages) as any[]) {
        const url = page?.imageinfo?.[0]?.url;
        if (url && page.title) {
          portraitCache.set(page.title, url);
          // Extract name from "File:Foo portrait.png"
          const name = page.title.replace(/^File:/, "").replace(/ portrait\.png$/, "");
          result[name] = url;
        }
      }
    } catch {}
  }

  persistPortraitCache();
  return result;
}

/** Resolve API class string (e.g. "Mercenary3") to display name and base class. */
function useClassInfo() {
  const [classMap, setClassMap] = useState<Record<string, { displayName: string; baseClass: string }>>({});

  useEffect(() => {
    fetch("/data/tree.json")
      .then((r) => r.json())
      .then((data) => {
        const map: Record<string, { displayName: string; baseClass: string }> = {};
        for (const cls of data.classes ?? []) {
          map[cls.name] = { displayName: cls.name, baseClass: cls.name };
          for (const asc of cls.ascendancies ?? []) {
            const intId = asc.internalId ?? asc.id;
            map[intId] = { displayName: asc.name, baseClass: cls.name };
            map[asc.name] = { displayName: asc.name, baseClass: cls.name };
          }
        }
        setClassMap(map);
      })
      .catch(() => {});
  }, []);

  return { classMap };
}

/** Fetch and cache portrait URLs for characters, keyed by display name. */
function usePortraits(characters: PoeCharacterEntry[], classMap: Record<string, { displayName: string; baseClass: string }>) {
  const [portraits, setPortraits] = useState<Record<string, string>>({});

  // Collect unique display names that need portraits
  const displayNames = useMemo(() => {
    const names = new Set<string>();
    for (const char of characters) {
      const info = classMap[char.class];
      if (info) {
        names.add(info.displayName);
        if (info.baseClass !== info.displayName) names.add(info.baseClass);
      }
    }
    return [...names];
  }, [characters, classMap]);

  useEffect(() => {
    if (displayNames.length === 0) return;
    resolvePortraits(displayNames).then((resolved) => {
      if (Object.keys(resolved).length > 0) {
        setPortraits((prev) => ({ ...prev, ...resolved }));
      }
    });
  }, [displayNames]);

  return portraits;
}

function ClassPortrait({ apiClass, classMap, portraits, size = 40 }: {
  apiClass: string;
  classMap: Record<string, { displayName: string; baseClass: string }>;
  portraits: Record<string, string>;
  size?: number;
}) {
  const info = classMap[apiClass];
  const displayName = info?.displayName ?? apiClass;
  const url = portraits[displayName];

  if (!url) {
    return <div className="shrink-0 rounded bg-poe-border" style={{ width: size, height: size }} />;
  }

  return (
    <img
      src={url}
      alt={displayName}
      className="shrink-0 rounded object-cover object-top"
      style={{ width: size, height: size }}
    />
  );
}

interface MainPageProps {
  calcClient: CalcClient | null;
  engineStatus: string;
}

export function MainPage({ calcClient, engineStatus }: MainPageProps) {
  const { token, account, characters, loading, error, setToken, setAccount, setCharacters, setLoading, setError, logout: authLogout } = useAuthStore();
  const { setBuild, setImportCode, setOriginalImportCode, setSourceCharacter, setSnapshotName } = useBuildStore();
  const { classMap } = useClassInfo();
  const portraits = usePortraits(characters, classMap);

  const [importInput, setImportInput] = useState(() => {
    try { return localStorage.getItem("pob-import-code") || ""; } catch { return ""; }
  });
  const [importError, setImportError] = useState<string | null>(null);
  const [importLoading, setImportLoading] = useState(false);
  const [charLoading, setCharLoading] = useState<string | null>(null);
  const [selectedLeague, setSelectedLeague] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotMap>({});
  const [deletingSnap, setDeletingSnap] = useState<string | null>(null);
  const [expandedChars, setExpandedChars] = useState<Set<string>>(new Set());
  const [showToken, setShowToken] = useState(false);

  const refreshCharacters = useCallback(async (t: string) => {
    setLoading(true);
    setError(null);
    try {
      const chars = await fetchCharacterList(t);
      setCharacters(chars);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to fetch characters");
    } finally {
      setLoading(false);
    }
  }, [setLoading, setError, setCharacters]);

  const refreshSnapshots = useCallback(async (t: string) => {
    try {
      const snaps = await listSnapshots(t);
      setSnapshots(snaps);
    } catch (e) {
      console.warn("Failed to fetch snapshots:", e);
    }
  }, []);

  // Handle OAuth callback on mount
  useEffect(() => {
    (async () => {
      try {
        const result = await handleCallback();
        if (result) {
          setToken(result.token);
          if (result.account) setAccount(result.account);
          await refreshCharacters(result.token);
          refreshSnapshots(result.token);
          return;
        }
      } catch (e) {
        console.error("OAuth callback error:", e);
      }

      // Check for existing token — only fetch if no cached characters
      if (isLoggedIn()) {
        try {
          const t = await getToken();
          if (t) {
            setToken(t);
            refreshSnapshots(t);
            if (characters.length === 0) {
              await refreshCharacters(t);
            }
          }
        } catch {
          // Token expired/invalid
        }
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const doImport = useCallback((code: string) => {
    const xml = decodeBuildCode(code);
    const parsed = parseBuildXml(xml);
    setBuild(parsed);
    setImportCode(code);
    setOriginalImportCode(code);
  }, [setBuild, setImportCode, setOriginalImportCode]);

  const handleImport = useCallback(async () => {
    setImportError(null);
    const input = importInput.trim();
    if (!input) return;

    const ninjaUrl = parsePoeNinjaUrl(input);
    if (ninjaUrl) {
      setImportLoading(true);
      try {
        const code = await fetchPoeNinjaBuild(ninjaUrl.account, ninjaUrl.character);
        doImport(code);
      } catch (e) {
        setImportError(e instanceof Error ? e.message : "Failed to fetch from poe.ninja");
      } finally {
        setImportLoading(false);
      }
      return;
    }

    try {
      doImport(input);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "Failed to decode build");
    }
  }, [importInput, doImport]);

  const handleCharacterImport = useCallback(async (char: PoeCharacterEntry) => {
    if (!calcClient || !token) return;
    setCharLoading(char.name);
    setImportError(null);

    try {
      // Fetch full character data from PoE API
      const { fetchCharacter } = await import("@/utils/poe-api");
      const charDetail = await fetchCharacter(token, char.name);

      // Send to Lua worker for import
      const result = await calcClient.importCharacter(JSON.stringify(charDetail));
      if (result.error) {
        setImportError(`Import failed: ${result.error}`);
        setCharLoading(null);
        return;
      }

      // The worker returns raw XML — encode it and feed through normal pipeline
      const { encodeBuildCode } = await import("@/worker/build-decoder");
      const code = encodeBuildCode(result.code);
      setSourceCharacter(char.name);
      setSnapshotName(null);
      doImport(code);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "Character import failed");
    } finally {
      setCharLoading(null);
    }
  }, [calcClient, token, doImport]);

  const handleSnapshotLoad = useCallback((charName: string, snapName: string, code: string) => {
    try {
      setSourceCharacter(charName);
      setSnapshotName(snapName);
      doImport(code);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "Failed to load snapshot");
    }
  }, [doImport, setSourceCharacter, setSnapshotName]);

  const handleSnapshotDelete = useCallback(async (charName: string, snapName: string) => {
    if (!token) return;
    const key = `${charName}/${snapName}`;
    setDeletingSnap(key);
    try {
      await deleteSnapshot(token, charName, snapName);
      setSnapshots((prev) => {
        const next = { ...prev };
        if (next[charName]) {
          const { [snapName]: _, ...rest } = next[charName];
          if (Object.keys(rest).length === 0) delete next[charName];
          else next[charName] = rest;
        }
        return next;
      });
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "Failed to delete snapshot");
    } finally {
      setDeletingSnap(null);
    }
  }, [token]);

  const handleLogout = useCallback(() => {
    logout();
    authLogout();
  }, [authLogout]);

  // Group characters by league, sorted by most characters (current league first)
  const charsByLeague = useMemo(() => {
    const acc: Record<string, PoeCharacterEntry[]> = {};
    for (const char of characters) {
      (acc[char.league] ??= []).push(char);
    }
    return acc;
  }, [characters]);

  const leagues = useMemo(() => {
    const permanent = new Set(["Standard", "Hardcore"]);
    return Object.keys(charsByLeague).sort((a, b) => {
      const aTemp = permanent.has(a) ? 0 : 1;
      const bTemp = permanent.has(b) ? 0 : 1;
      if (aTemp !== bTemp) return bTemp - aTemp; // temp leagues first
      return (charsByLeague[b]?.length ?? 0) - (charsByLeague[a]?.length ?? 0);
    });
  }, [charsByLeague]);

  // Default to the league with the most characters (usually the current league)
  const activeLeague = selectedLeague && charsByLeague[selectedLeague] ? selectedLeague : leagues[0] ?? null;
  const activeChars = activeLeague ? (charsByLeague[activeLeague] ?? []) : [];

  const engineReady = engineStatus === "ready";

  return (
    <div className="flex h-[100dvh] w-screen items-center justify-center bg-poe-bg p-4">
      <div className="w-full max-w-lg">
        {/* Header */}
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-poe-accent">PoB Web</h1>
          <p className="mt-1 text-sm text-gray-500">Path of Building for PoE2 — in the browser</p>
        </div>

        {/* Character List (logged in) */}
        {token && (
          <div className="mb-6 rounded border border-poe-border bg-poe-panel p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm text-gray-400">
                {account ? <>{account}</> : "Logged in"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  className="text-xs text-gray-500 hover:text-gray-300 disabled:opacity-50"
                  onClick={() => token && refreshCharacters(token)}
                  disabled={loading}
                >
                  {loading ? "Refreshing..." : "Refresh"}
                </button>
                <button
                  className="text-xs text-gray-500 hover:text-gray-300"
                  onClick={handleLogout}
                >
                  Logout
                </button>
                <button
                  className={`text-xs ${showToken ? "text-poe-accent" : "text-gray-500 hover:text-gray-300"}`}
                  onClick={() => setShowToken(!showToken)}
                >
                  {showToken ? "Hide Token" : "Show Token"}
                </button>
              </div>
            </div>

            {/* Token display for overlay integration */}
            {showToken && token && (
              <div className="mb-3 rounded bg-poe-bg/80 p-3">
                <p className="mb-1 text-[10px] text-gray-500">Copy this token to use in Moonshine overlay:</p>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={btoa(JSON.stringify({
                      t: token,
                      r: localStorage.getItem("poe-refresh-token") || "",
                      e: Number(localStorage.getItem("poe-token-expiry") || 0),
                    }))}
                    className="flex-1 rounded border border-poe-border bg-poe-bg px-2 py-1 text-xs text-gray-400 focus:outline-none"
                    onFocus={(e) => e.target.select()}
                  />
                  <button
                    className="rounded bg-poe-accent/80 px-2 py-1 text-xs font-medium text-poe-bg"
                    onClick={() => {
                      const data = btoa(JSON.stringify({
                        t: token,
                        r: localStorage.getItem("poe-refresh-token") || "",
                        e: Number(localStorage.getItem("poe-token-expiry") || 0),
                      }));
                      navigator.clipboard.writeText(data).catch(() => {});
                    }}
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            {loading ? (
              <div className="py-4 text-center text-sm text-gray-500">Loading characters...</div>
            ) : characters.length === 0 ? (
              <div className="py-4 text-center text-sm text-gray-500">No characters found</div>
            ) : (
              <>
                {leagues.length > 1 && (
                  <select
                    className="mb-2 w-full rounded border border-poe-border bg-poe-bg px-3 py-1.5 text-sm text-poe-text focus:border-poe-accent focus:outline-none"
                    value={activeLeague ?? ""}
                    onChange={(e) => setSelectedLeague(e.target.value)}
                  >
                    {leagues.map((league) => (
                      <option key={league} value={league}>
                        {league} ({charsByLeague[league]?.length ?? 0})
                      </option>
                    ))}
                  </select>
                )}
                <div className="max-h-80 space-y-1 overflow-y-auto">
                  {activeChars.sort((a, b) => b.level - a.level).map((char) => {
                    const info = classMap[char.class];
                    const displayClass = info?.displayName ?? char.class;
                    const baseClass = info?.baseClass;
                    const isAscended = baseClass && displayClass !== baseClass;
                    const charSnaps = snapshots[char.name];
                    const hasSnaps = charSnaps && Object.keys(charSnaps).length > 0;
                    const isExpanded = expandedChars.has(char.name);
                    return (
                      <div key={char.id}>
                        <div className="flex w-full items-center gap-3 rounded px-3 py-2 text-left text-sm transition hover:bg-poe-bg">
                          {hasSnaps && (
                            <button
                              className="shrink-0 text-gray-500 hover:text-gray-300"
                              onClick={() => setExpandedChars((prev) => {
                                const next = new Set(prev);
                                if (next.has(char.name)) next.delete(char.name);
                                else next.add(char.name);
                                return next;
                              })}
                            >
                              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={`transition-transform ${isExpanded ? "rotate-90" : ""}`}>
                                <path d="M4 2L8 6L4 10" />
                              </svg>
                            </button>
                          )}
                          <button
                            className="flex min-w-0 flex-1 items-center gap-3 disabled:opacity-50"
                            onClick={() => handleCharacterImport(char)}
                            disabled={!engineReady || !!charLoading}
                          >
                            <ClassPortrait apiClass={char.class} classMap={classMap} portraits={portraits} size={40} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-poe-text">{char.name}</div>
                              <div className="truncate text-xs text-gray-500">
                                {isAscended ? (
                                  <>{displayClass} <span className="text-gray-600">({baseClass})</span></>
                                ) : displayClass}
                              </div>
                            </div>
                            <span className="shrink-0 text-xs text-gray-500">
                              {charLoading === char.name ? "Importing..." : `Lv ${char.level}`}
                            </span>
                          </button>
                        </div>
                        {/* Snapshots list */}
                        {hasSnaps && isExpanded && (
                          <div className="ml-8 space-y-0.5 pb-1">
                            {Object.entries(charSnaps).sort(([,a], [,b]) => b.savedAt - a.savedAt).map(([snapName, snap]) => (
                              <div key={snapName} className="group flex items-center gap-2 rounded px-3 py-1 text-xs hover:bg-poe-bg">
                                <button
                                  className="min-w-0 flex-1 truncate text-left text-poe-accent hover:text-poe-accent/80"
                                  onClick={() => handleSnapshotLoad(char.name, snapName, snap.code)}
                                  title={`Load snapshot "${snapName}" (saved ${new Date(snap.savedAt).toLocaleString()})`}
                                >
                                  {snapName}
                                </button>
                                <span className="shrink-0 text-gray-600">{new Date(snap.savedAt).toLocaleDateString()}</span>
                                <button
                                  className="shrink-0 text-gray-600 opacity-0 transition hover:text-red-400 group-hover:opacity-100"
                                  onClick={() => handleSnapshotDelete(char.name, snapName)}
                                  disabled={deletingSnap === `${char.name}/${snapName}`}
                                  title={`Delete snapshot "${snapName}"`}
                                >
                                  {deletingSnap === `${char.name}/${snapName}` ? "..." : "×"}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {/* Login button (not logged in) */}
        {!token && (
          <div className="mb-6">
            <button
              className="w-full rounded bg-poe-accent px-4 py-3 text-sm font-medium text-white transition hover:brightness-110"
              onClick={startLogin}
            >
              Login with Path of Exile
            </button>
          </div>
        )}

        {/* Manual import */}
        <div className="rounded border border-poe-border bg-poe-panel p-4">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
            Import Build
          </h2>
          <textarea
            className="w-full rounded border border-poe-border bg-poe-bg p-3 font-mono text-xs text-poe-text placeholder-gray-600 focus:border-poe-accent focus:outline-none"
            rows={3}
            placeholder="Paste PoB code or poe.ninja character URL..."
            value={importInput}
            onChange={(e) => setImportInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) handleImport();
            }}
          />
          <button
            className="mt-2 w-full rounded bg-poe-accent/80 px-4 py-2 text-sm font-medium text-white transition hover:bg-poe-accent disabled:opacity-50"
            onClick={handleImport}
            disabled={!importInput.trim() || importLoading}
          >
            {importLoading ? "Fetching..." : "Import"}
          </button>
        </div>

        {/* Error display */}
        {(importError || error) && (
          <p className="mt-3 text-center text-xs text-red-400">{importError || error}</p>
        )}

        {/* Engine status */}
        {engineStatus === "loading" && (
          <p className="mt-3 text-center text-xs text-yellow-400">Engine booting...</p>
        )}

        {/* GGG disclaimer */}
        <p className="mt-6 text-center text-[10px] text-gray-700">
          Not affiliated with or endorsed by Grinding Gear Games
        </p>
      </div>
    </div>
  );
}
