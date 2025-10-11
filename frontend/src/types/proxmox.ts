// Proxmox API Types
// Based on the C# desktop client implementation

export interface RealmData {
  realm: string;
  comment?: string;
  type: string;
}

export interface DataTicket {
  ticket: string;
  CSRFPreventionToken: string;
  username: string;
}

export interface ServerInfo {
  server: string;
  port: string;
  skipSSL: boolean;
  username?: string;
  password?: string;
  realm?: string;
}

export interface NodeData {
  level: string;
  type: string;
  node: string;
  status: string;
  ssl_fingerprint?: string;
  id: string;
}

export interface MachineData {
  pid?: number;
  vmid: number;
  name: string;
  nodename?: string;
  type: 'qemu' | 'lxc';
  cpu: number;
  cpus: number;
  mem: number;
  maxmem: number;
  netin?: number;
  netout?: number;
  disk: number;
  diskread?: number;
  diskwrite?: number;
  maxdisk: number;
  swap?: number;
  maxswap?: number;
  tags?: string;
  uptime: number;
  status: 'running' | 'stopped' | 'paused';
  serial?: number;
  lock?: string;
  pool?: string;
}

export interface PoolData {
  poolid: string;
  comment?: string;
}

export interface AutoStopSettings {
  enabled: boolean;
  allowedVmids: number[];
  requireAdmin: boolean;
}

export interface ProxmoxApiResponse<T> {
  data: T;
}

export interface LoginRequest {
  username: string;
  password: string;
  realm: string;
}

export interface TotpChallengeRequest {
  username: string;
  password: string; // "totp:{code}"
  'tfa-challenge': string;
}

export interface PowerAction {
  action: 'start' | 'stop' | 'shutdown' | 'reboot' | 'suspend' | 'resume';
}

export interface ConsoleInfo {
  type: 'novnc' | 'xtermjs' | 'spice';
  url: string;
  vmid: number;
  node: string;
}

export interface SpiceProxyData {
  title: string;
  'toggle-fullscreen': string;
  proxy: string;
  type: string;
  ca: string;
  'host-subject': string;
  'secure-attention': string;
  'tls-port': number;
  password: string;
  'release-cursor': string;
  'delete-this-file': number;
  host: string;
}

