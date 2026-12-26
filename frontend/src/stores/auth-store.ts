import { create } from 'zustand';
import { proxmoxApi, type SessionMeta } from '@/services/proxmox-api';
import type { AuthenticatedSessionView, SessionView, StaffRole } from '@/types/proxmox';

export interface AuthState {
  username: string | null;
  displayName: string | null;
  roles: StaffRole[];
  isStudent: boolean;
  isAlumni: boolean;
  hasPveAdmin: boolean;
  ownerClaimed: boolean;
  isStaff: boolean;
  login: (username: string, password: string, realm: string, otp?: string) => Promise<AuthenticatedSessionView>;
  logout: () => void;
  refreshSession: () => Promise<SessionView>;
}

const EMPTY_AUTH = {
  username: null,
  displayName: null,
  roles: [] as StaffRole[],
  isStudent: false,
  isAlumni: false,
  hasPveAdmin: false,
  isStaff: false,
};

function fromMeta(meta: SessionMeta | null) {
  if (!meta) return { ...EMPTY_AUTH, ownerClaimed: true };
  return {
    username: meta.username,
    displayName: meta.displayName,
    roles: meta.roles,
    isStudent: meta.isStudent,
    isAlumni: Boolean(meta.isAlumni),
    hasPveAdmin: meta.hasPveAdmin,
    ownerClaimed: meta.ownerClaimed,
    isStaff: meta.roles.length > 0 || meta.hasPveAdmin,
  };
}

// Restore synchronously so deep links (/exam, console pop-ups, /admin/*) don't bounce through the sign-in page.
const restored = proxmoxApi.loadSession();

export const useAuthStore = create<AuthState>((set) => ({
  ...fromMeta(restored),

  login: async (username, password, realm, otp) => {
    const view = await proxmoxApi.login(username, password, realm, otp);
    set({
      username: view.username,
      displayName: view.displayName,
      roles: view.roles,
      isStudent: view.isStudent,
      isAlumni: Boolean(view.isAlumni),
      hasPveAdmin: view.hasPveAdmin,
      ownerClaimed: view.ownerClaimed,
      isStaff: view.roles.length > 0 || view.hasPveAdmin,
    });
    return view;
  },

  logout: () => {
    set((s) => ({ ...EMPTY_AUTH, ownerClaimed: s.ownerClaimed }));
    void proxmoxApi.logout();
  },

  refreshSession: async () => {
    const view = await proxmoxApi.session();
    if (view.authenticated) {
      set({
        username: view.username,
        displayName: view.displayName,
        roles: view.roles,
        isStudent: view.isStudent,
        isAlumni: Boolean(view.isAlumni),
        hasPveAdmin: view.hasPveAdmin,
        ownerClaimed: view.ownerClaimed,
        isStaff: view.roles.length > 0 || view.hasPveAdmin,
      });
    } else {
      set({ ...EMPTY_AUTH, ownerClaimed: view.ownerClaimed });
    }
    return view;
  },
}));

proxmoxApi.setSessionUpdateHandler((meta) => {
  if (meta) {
    useAuthStore.setState({
      username: meta.username,
      displayName: meta.displayName,
      roles: meta.roles,
      isStudent: meta.isStudent,
      isAlumni: Boolean(meta.isAlumni),
      hasPveAdmin: meta.hasPveAdmin,
      ownerClaimed: meta.ownerClaimed,
      isStaff: meta.roles.length > 0 || meta.hasPveAdmin,
    });
  }
});

proxmoxApi.setUnauthorizedHandler(() => {
  proxmoxApi.clearSession();
  useAuthStore.setState((s) => ({ ...EMPTY_AUTH, ownerClaimed: s.ownerClaimed }));
});
