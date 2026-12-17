import { create } from 'zustand';
import { proxmoxApi } from '@/services/proxmox-api';

interface AuthState {
  username: string | null;
  login: (username: string, password: string, realm: string, otp?: string) => Promise<void>;
  logout: () => void;
}

// Restore synchronously so deep links (/exam, console pop-ups) don't bounce through the sign-in page.
const restored = proxmoxApi.loadSession();

export const useAuthStore = create<AuthState>((set) => ({
  username: restored?.username ?? null,

  login: async (username, password, realm, otp) => {
    const t = await proxmoxApi.login(username, password, realm, otp);
    set({ username: t.username });
  },

  logout: () => {
    proxmoxApi.clearSession();
    set({ username: null });
  },
}));

proxmoxApi.setUnauthorizedHandler(() => useAuthStore.getState().logout());
