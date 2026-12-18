import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { idbStorage } from './idb-storage';
import { genId } from '../utils/id';

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
}

interface WorkspaceState {
  workspaces: Workspace[];
  /** Insert or find a workspace by name (case-insensitive). */
  addOrGet: (name: string) => Workspace;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
}

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      workspaces: [],

      addOrGet: (name) => {
        const trimmed = name.trim() || 'general';
        const existing = get().workspaces.find(
          w => w.name.toLowerCase() === trimmed.toLowerCase()
        );
        if (existing) return existing;
        const workspace: Workspace = { id: genId(), name: trimmed, createdAt: Date.now() };
        set(s => ({ workspaces: [...s.workspaces, workspace] }));
        return workspace;
      },

      rename: (id, name) =>
        set(s => ({
          workspaces: s.workspaces.map(w =>
            w.id === id ? { ...w, name: name.trim() || w.name } : w
          ),
        })),

      remove: (id) =>
        set(s => ({ workspaces: s.workspaces.filter(w => w.id !== id) })),
    }),
    {
      name: 'gia-workspaces',
      version: 1,
      storage: createJSONStorage(() => idbStorage),
      partialize: (s) => ({ workspaces: s.workspaces }),
    }
  )
);

/** Non-hook read, for prompt building and headers. */
export function workspaceName(id?: string): string {
  if (!id) return 'General';
  if (id === 'general') return 'General';
  return useWorkspaceStore.getState().workspaces.find(w => w.id === id)?.name || id;
}
