import axios from 'axios';
import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import { promisify } from 'node:util';
import { query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { pveError, pveHttpsAgent } from './proxmox.js';
import {
  asNodeToken,
  getNode,
  MAC_RE,
  nodeDecryptedToken,
  nodePowerConfig,
  type IpmiPowerConfig,
  type ProxmoxNode,
  type RedfishPowerConfig,
  type WebhookPowerConfig,
  type WolPowerConfig,
} from './nodes.js';
import { listLabs, reclaimLabToAssigned } from './labs.js';

const execFileAsync = promisify(execFile);

/** Build a standard 102-byte Wake-on-LAN magic packet (`6 x 0xFF` + `16 x 6-byte MAC`). */
export function buildWolMagicPacket(mac: string): Buffer {
  if (!MAC_RE.test(mac.trim())) {
    throw new Error(`Invalid MAC address for Wake-on-LAN: ${mac}`);
  }
  const hex = mac.trim().replace(/[:-]/g, '');
  const macBytes = Buffer.from(hex, 'hex');
  if (macBytes.length !== 6) throw new Error(`Invalid MAC address length: ${mac}`);

  const packet = Buffer.alloc(102);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

/** Send 3 UDP Wake-on-LAN magic packets spaced 100ms apart for switch reliability. */
export async function sendWolWake(cfg: WolPowerConfig): Promise<void> {
  const packet = buildWolMagicPacket(cfg.mac);
  const address = cfg.broadcastIp || '255.255.255.255';
  const port = cfg.port || 9;

  await new Promise<void>((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', (err) => {
      sock.close();
      reject(err);
    });
    sock.bind(0, () => {
      sock.setBroadcast(true);
      let sent = 0;
      const sendNext = () => {
        sock.send(packet, 0, packet.length, port, address, (err) => {
          if (err) {
            sock.close();
            reject(err);
            return;
          }
          sent++;
          if (sent >= 3) {
            sock.close();
            resolve();
          } else {
            setTimeout(sendNext, 100);
          }
        });
      };
      sendNext();
    });
  });
}

/** Power on a server via DMTF Redfish BMC HTTPS API (Dell iDRAC, HPE iLO, Supermicro, Lenovo XClarity). */
export async function sendRedfishWake(cfg: RedfishPowerConfig): Promise<void> {
  const client = axios.create({
    httpsAgent: pveHttpsAgent,
    timeout: 15_000,
    auth: { username: cfg.username, password: cfg.password },
  });

  let resetUrl: string;
  if (/\/Actions\/ComputerSystem\.Reset$/i.test(cfg.bmcUrl)) {
    resetUrl = cfg.bmcUrl;
  } else if (cfg.systemId) {
    resetUrl = `${cfg.bmcUrl}/redfish/v1/Systems/${encodeURIComponent(cfg.systemId)}/Actions/ComputerSystem.Reset`;
  } else {
    const sysRes = await client.get(`${cfg.bmcUrl}/redfish/v1/Systems`);
    const firstMember: string | undefined = sysRes.data?.Members?.[0]?.['@odata.id'];
    if (!firstMember) throw new Error(`Redfish BMC at ${cfg.bmcUrl} returned no ComputerSystem entries.`);
    const baseOrigin = new URL(cfg.bmcUrl).origin;
    resetUrl = `${baseOrigin}${firstMember.replace(/\/+$/, '')}/Actions/ComputerSystem.Reset`;
  }

  await client.post(resetUrl, { ResetType: 'On' });
}

/** Power on a server via IPMI v2.0 RMCP+ (`ipmitool`), with automatic Redfish HTTPS fallback if `ipmitool` is absent. */
export async function sendIpmiWake(cfg: IpmiPowerConfig): Promise<void> {
  try {
    await execFileAsync(
      'ipmitool',
      [
        '-I',
        'lanplus',
        '-H',
        cfg.host,
        '-p',
        String(cfg.port ?? 623),
        '-U',
        cfg.username,
        '-P',
        cfg.password,
        'chassis',
        'power',
        'on',
      ],
      { timeout: 15_000 },
    );
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      // Dev hosts without ipmitool installed: try Redfish HTTPS against the same BMC IP
      await sendRedfishWake({ bmcUrl: `https://${cfg.host}`, username: cfg.username, password: cfg.password });
      return;
    }
    throw new Error(`IPMI power-on failed for ${cfg.host}: ${err?.stderr?.trim() || err?.message || String(err)}`);
  }
}

/** Power on a server or cloud instance via configurable HTTP webhook (Smart PDU, Home Assistant, cloud API). */
export async function sendWebhookWake(cfg: WebhookPowerConfig, meta: { slug: string; name: string; host: string }): Promise<void> {
  const method = cfg.method ?? 'POST';
  const payload =
    method === 'GET'
      ? undefined
      : cfg.body
        ? cfg.body
        : { action: 'wake', node: meta.slug, name: meta.name, host: meta.host };

  await axios.request({
    url: cfg.wakeUrl,
    method,
    headers: cfg.headers,
    data: payload,
    httpsAgent: pveHttpsAgent,
    timeout: 15_000,
  });
}

/** Fire the configured power-on driver for `node` and mark it `power_state = 'waking'`. */
export async function wakeProxmoxNode(node: ProxmoxNode): Promise<ProxmoxNode> {
  if (node.power_driver === 'none') {
    throw new Error(`Node “${node.name}” has no power-on driver configured. Configure Wake-on-LAN, Redfish, IPMI or Webhook first.`);
  }
  const cfg = nodePowerConfig(node);
  if (!cfg) {
    throw new Error(`Node “${node.name}” is missing its power driver configuration.`);
  }

  if (node.power_driver === 'wol') await sendWolWake(cfg as WolPowerConfig);
  else if (node.power_driver === 'redfish') await sendRedfishWake(cfg as RedfishPowerConfig);
  else if (node.power_driver === 'ipmi') await sendIpmiWake(cfg as IpmiPowerConfig);
  else if (node.power_driver === 'webhook') await sendWebhookWake(cfg as WebhookPowerConfig, { slug: node.slug, name: node.name, host: node.host });

  await query(
    `UPDATE proxmox_nodes
     SET power_state = 'waking',
         wake_sent_at = NOW(),
         idle_since = NULL,
         last_error = NULL,
         sched_state = CASE WHEN sched_state = 'draining' THEN 'online' ELSE sched_state END
     WHERE id = $1`,
    [node.id],
  );
  logger.info(`Sent ${node.power_driver} power-on signal to node ${node.slug} (${node.host})`);
  return (await getNode(node.id))!;
}

const isExamLabTagged = (tags: unknown) =>
  String(tags ?? '')
    .split(/[;,\s]+/)
    .some((t) => t === 'examlab' || t === 'examlab-placeholder');

/**
 * Safely shut down a non-primary Proxmox server via the Proxmox API (`POST /nodes/:node/status command=shutdown`).
 * Blocks immediately if:
 * - the node is the Primary server,
 * - ANY running or paused VM/CT exists on the node (whether Exam Lab or a foreign homelab service),
 * - any Proxmox task (backup, clone, restore) is currently running on the node, or
 * - a pinned lab lives on the node (unless `allowPinned` is true for explicit manual admin shutdown).
 * Any stopped non-pinned Exam Lab pools remaining on the node are cleanly reclaimed back to `assigned` before power-off.
 */
export async function safeShutdownProxmoxNode(
  node: ProxmoxNode,
  opts: { allowPinned?: boolean } = {},
): Promise<{ message: string; node: ProxmoxNode }> {
  if (node.is_primary) {
    throw new Error('The Primary Proxmox node holds student accounts and authentication and cannot be shut down from Exam Lab.');
  }
  if (!nodeDecryptedToken(node)) {
    throw new Error(`Node “${node.name}” needs an ExamLabController API token (with Sys.PowerMgmt) to shut down via API.`);
  }
  if (node.power_state === 'offline' || node.power_state === 'shutting_down') {
    return { message: `Node “${node.name}” is already ${node.power_state}.`, node };
  }

  const api = asNodeToken(node, 15_000);
  const resources: Record<string, any>[] = (await api.get('cluster/resources')).data.data ?? [];
  const guestsOnNode = resources.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template && r.node === node.pve_node);
  const runningGuests = guestsOnNode.filter((g) => g.status === 'running' || g.status === 'paused');

  const foreignRunning = runningGuests.filter((g) => !isExamLabTagged(g.tags));
  if (foreignRunning.length > 0) {
    const names = foreignRunning.slice(0, 4).map((g) => `${g.name || g.vmid} (${g.vmid})`).join(', ');
    throw new Error(
      `Shutdown blocked: ${foreignRunning.length} non-Exam-Lab machine${foreignRunning.length === 1 ? ' is' : 's are'} running on ${node.name}: ${names}.`,
    );
  }

  if (runningGuests.length > 0) {
    const names = runningGuests.slice(0, 4).map((g) => `${g.name || g.vmid}`).join(', ');
    throw new Error(
      `Shutdown blocked: ${runningGuests.length} student lab machine${runningGuests.length === 1 ? ' is' : 's are'} still running on ${node.name} (${names}). Drain or stop them first.`,
    );
  }

  // Check for active Proxmox background tasks (vzdump backups, clones, storage migrations)
  try {
    const runningTasks: any[] = (await api.get(`nodes/${node.pve_node}/tasks`, { params: { source: 'active' } })).data.data ?? [];
    const active = runningTasks.filter((t) => !t.endtime);
    if (active.length > 0) {
      throw new Error(`Shutdown blocked: ${active.length} background Proxmox task(s) are still running on ${node.name}.`);
    }
  } catch (e) {
    if ((e as Error).message.startsWith('Shutdown blocked:')) throw e;
  }

  // Reclaim any stopped non-pinned Exam Lab pools on this node so student assignments return cleanly to `assigned`
  const labsOnNode = (await listLabs()).filter((l) => l.node_id === node.id);
  const pinnedOnNode = labsOnNode.filter((l) => l.pinned);
  if (pinnedOnNode.length > 0 && !opts.allowPinned) {
    throw new Error(`Shutdown skipped: ${pinnedOnNode.length} pinned lab(s) reside on ${node.name}. Unpin or reclaim them first.`);
  }

  for (const lab of labsOnNode.filter((l) => !l.pinned)) {
    await reclaimLabToAssigned(lab.id);
  }

  try {
    await api.post(`nodes/${node.pve_node}/status`, new URLSearchParams({ command: 'shutdown' }));
  } catch (e) {
    throw new Error(`Proxmox refused host shutdown on ${node.name}: ${pveError(e)}`);
  }

  await query(
    `UPDATE proxmox_nodes
     SET power_state = 'shutting_down', sched_state = 'draining', idle_since = NULL, last_error = NULL
     WHERE id = $1`,
    [node.id],
  );
  logger.info(`Sent clean host shutdown command to Proxmox node ${node.slug} (${node.host})`);
  return {
    message: `Shutdown command sent to ${node.name}.`,
    node: (await getNode(node.id))!,
  };
}
