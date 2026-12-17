import { query } from '../database/index.js';
import { config } from '../config/index.js';

export interface Settings {
  host: string; // empty until first-run setup (or PROXMOX_HOST) sets it
  port: number;
  apiToken: string; // user@realm!tokenid=secret — auto-stop only
  labSnapshot: string;
}

// Env values are only the starting point; once an admin saves, the database row wins.
let current: Settings = {
  host: config.proxmox.host,
  port: config.proxmox.port,
  apiToken: config.proxmox.apiToken,
  labSnapshot: config.labSnapshot,
};

export const settings = (): Settings => current;

export async function loadSettings(): Promise<void> {
  const r = await query('SELECT value FROM app_settings WHERE id = 1');
  if (r.rows[0]) current = { ...current, ...r.rows[0].value };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...current, ...patch };
  await query(
    `INSERT INTO app_settings (id, value) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [next],
  );
  current = next;
  return current;
}
