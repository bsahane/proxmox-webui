import { create } from 'zustand';
import { proxmoxApi } from '@/services/proxmox-api';
import type { DataTicket, ServerInfo } from '@/types/proxmox';

interface AuthState {
  isAuthenticated: boolean;
  ticket: DataTicket | null;
  serverInfo: ServerInfo | null;
  isLoading: boolean;
  error: string | null;
  
  // Actions
  login: (server: string, port: string, username: string, password: string, realm: string, skipSSL: boolean, otp?: string) => Promise<void>;
  logout: () => void;
  checkSession: () => boolean;
  clearError: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  isAuthenticated: false,
  ticket: null,
  serverInfo: null,
  isLoading: false,
  error: null,

  login: async (server, port, username, password, realm, skipSSL, otp) => {
    set({ isLoading: true, error: null });
    
    try {
      // Initialize API client
      proxmoxApi.initialize(server, port, skipSSL);
      
      // Attempt login
      await proxmoxApi.login(username, password, realm, otp);
      
      // Get session data
      const ticket = proxmoxApi.getTicket();
      const serverInfo = proxmoxApi.getServerInfo();
      
      set({
        isAuthenticated: true,
        ticket,
        serverInfo,
        isLoading: false,
        error: null,
      });
    } catch (error: any) {
      set({
        isAuthenticated: false,
        ticket: null,
        isLoading: false,
        error: error.message || 'Login failed',
      });
      throw error;
    }
  },

  logout: () => {
    proxmoxApi.clearSession();
    set({
      isAuthenticated: false,
      ticket: null,
      serverInfo: null,
      error: null,
    });
  },

  checkSession: () => {
    const hasSession = proxmoxApi.loadSession();
    if (hasSession) {
      const ticket = proxmoxApi.getTicket();
      const serverInfo = proxmoxApi.getServerInfo();
      set({
        isAuthenticated: true,
        ticket,
        serverInfo,
      });
    }
    return hasSession;
  },

  clearError: () => set({ error: null }),
}));

