/**
 * Client for the snapshot API — stores named build snapshots per character.
 * All endpoints require a valid PoE OAuth token + account name.
 */

import { useAuthStore } from "@/store/auth-store";

export interface Snapshot {
  code: string;
  savedAt: number;
}

/** All snapshots grouped by character name → snapshot name. */
export type SnapshotMap = Record<string, Record<string, Snapshot>>;

async function snapshotFetch(path: string, token: string, init?: RequestInit): Promise<Response> {
  const account = useAuthStore.getState().account;
  const res = await fetch(`/api/snapshots${path}`, {
    ...init,
    headers: {
      ...init?.headers,
      Authorization: `Bearer ${token}`,
      ...(account ? { "X-PoE-Account": account } : {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Snapshot API ${res.status}: ${text}`);
  }
  return res;
}

export async function listSnapshots(token: string): Promise<SnapshotMap> {
  const res = await snapshotFetch("", token);
  return res.json();
}

export async function saveSnapshot(token: string, charName: string, snapName: string, code: string): Promise<void> {
  await snapshotFetch(`/${encodeURIComponent(charName)}/${encodeURIComponent(snapName)}`, token, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
}

export async function deleteSnapshot(token: string, charName: string, snapName: string): Promise<void> {
  await snapshotFetch(`/${encodeURIComponent(charName)}/${encodeURIComponent(snapName)}`, token, {
    method: "DELETE",
  });
}
