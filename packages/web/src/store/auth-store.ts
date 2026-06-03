import { create } from "zustand";
import type { PoeCharacterEntry } from "@/utils/poe-api";

const CHARS_CACHE_KEY = "pob-characters";
const ACCOUNT_CACHE_KEY = "pob-account";

function loadCachedCharacters(): PoeCharacterEntry[] {
  try {
    const stored = localStorage.getItem(CHARS_CACHE_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch { return []; }
}

function loadCachedAccount(): string | null {
  try { return localStorage.getItem(ACCOUNT_CACHE_KEY); } catch { return null; }
}

interface AuthState {
  token: string | null;
  account: string | null;
  characters: PoeCharacterEntry[];
  loading: boolean;
  error: string | null;

  setToken: (token: string | null) => void;
  setAccount: (account: string | null) => void;
  setCharacters: (chars: PoeCharacterEntry[]) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  token: null,
  account: loadCachedAccount(),
  characters: loadCachedCharacters(),
  loading: false,
  error: null,

  setToken: (token) => set({ token }),
  setAccount: (account) => {
    try {
      if (account) localStorage.setItem(ACCOUNT_CACHE_KEY, account);
      else localStorage.removeItem(ACCOUNT_CACHE_KEY);
    } catch {}
    set({ account });
  },
  setCharacters: (characters) => {
    try { localStorage.setItem(CHARS_CACHE_KEY, JSON.stringify(characters)); } catch {}
    set({ characters });
  },
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  logout: () => {
    try {
      localStorage.removeItem(CHARS_CACHE_KEY);
      localStorage.removeItem(ACCOUNT_CACHE_KEY);
    } catch {}
    set({ token: null, account: null, characters: [], error: null });
  },
}));
