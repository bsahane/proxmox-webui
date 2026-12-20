import type { BlueprintMachine, BlueprintSpec } from '@/types/proxmox';

/**
 * Course starters shown under Admin › Blueprints › New blueprint.
 *
 * A starter is only a pre-filled form: picking one opens the editor, nothing is saved until the admin
 * clicks "Create blueprint". To add your own course, append an entry to STARTERS below (or build it in
 * the editor once, then "Export JSON" and share the file; "Import JSON" loads it on another install).
 *
 * Template VMIDs are placeholders. Convention used here:
 *   9000 = RHEL 9 server (minimal)   9001 = RHEL 9 workstation (GUI)   9100 = utility (DNS/repos)
 * Point each machine at your own Proxmox templates in the editor before saving.
 *
 * Limits enforced by the backend: at most 12 machines, 1–32 cores, 64–65536 MiB, at most 4 extra disks of 1–500 GiB.
 */

export type Draft = { slug: string; name: string; spec: BlueprintSpec };

export type Starter = Draft & {
  /** Exam code shown in the picker, e.g. "EX200". */
  code: string;
  /** Short subject line shown next to the code. */
  title: string;
  group: 'core' | 'specialist' | 'other';
};

export const NETWORK: BlueprintSpec['network'] = {
  mode: 'isolated',
  addressing: 'per_student',
  cidr: '172.24.0.0/24',
  domain: 'domain0.example.com',
  dns: '172.24.0.254',
  gateway: '172.24.0.254',
};

const SERVER = 9000;
const WORKSTATION = 9001;

const m = (name: string, ip: number | null, memory = 2048, cores = 2, extra_disks: number[] = [], template = SERVER): BlueprintMachine => ({
  name,
  template,
  ip: ip === null ? null : `172.24.0.${ip}`,
  cores,
  memory,
  extra_disks,
});

const utility = m('utility', 100, 512, 1, [], 9100);
const workstation = m('workstation', 9, 4096, 2, [], WORKSTATION);

const course = (code: string, title: string, group: Starter['group'], machines: BlueprintMachine[], autostop_minutes = 120): Starter => ({
  code,
  title,
  group,
  slug: code.toLowerCase(),
  name: `${title} (${code}), RHEL 9`,
  spec: { network: NETWORK, machines, clone: 'linked', autostop_minutes },
});

export const STARTERS: Starter[] = [
  course('EX200', 'RHCSA', 'core', [utility, m('node1', 110), m('node2', 111, 2048, 2, [5, 5])], 180),
  course('EX294', 'RHCE', 'core', [utility, m('control', 20), ...[1, 2, 3, 4, 5].map((n) => m(`node${n}`, 20 + n, 1024, 1))]),

  // Specialist exams (RHCA electives). Layouts follow the classroom shape of each course; size them to your host.
  course('EX210', 'OpenStack administration', 'specialist', [
    utility,
    workstation,
    m('director', 50, 8192, 4),
    m('controller0', 51, 16384, 4),
    m('compute0', 61, 8192, 4),
    m('compute1', 62, 8192, 4),
    m('ceph0', 71, 4096, 2, [20, 20, 20]),
  ], 240),
  course('EX260', 'Ceph storage administration', 'specialist', [
    utility,
    workstation,
    m('clienta', 10),
    ...['serverc', 'serverd', 'servere'].map((n, i) => m(n, 12 + i, 4096, 2, [10, 10, 10])),
  ], 240),
  course('EX358', 'Services management and automation', 'specialist', [
    utility,
    workstation,
    m('servera', 10),
    m('serverb', 11, 2048, 2, [5]),
    m('serverc', 12, 2048, 2, [5]),
    m('serverd', 13),
  ]),
  course('EX362', 'Identity management', 'specialist', [
    utility,
    workstation,
    m('idm', 30, 4096),
    m('replica1', 31, 4096),
    m('servera', 10, 1024, 1),
  ]),
  course('EX403', 'Deployment and systems management (Satellite)', 'specialist', [
    utility,
    workstation,
    m('satellite', 15, 20480, 4, [100]),
    m('capsule', 16, 8192, 2, [50]),
    m('servera', 10, 1024, 1),
    m('serverb', 11, 1024, 1),
  ], 240),
  course('EX415', 'Linux security', 'specialist', [utility, workstation, m('servera', 10, 2048, 2, [5]), m('serverb', 11, 2048, 2, [5])]),
  course('EX436', 'High availability clustering', 'specialist', [
    utility,
    workstation,
    ...['nodea', 'nodeb', 'nodec'].map((n, i) => m(n, 41 + i)),
    m('storage', 40, 2048, 2, [10, 10]),
  ]),
  course('EX442', 'Linux performance tuning', 'specialist', [utility, workstation, m('servera', 10, 2048, 2, [5]), m('serverb', 11, 4096, 4, [5])]),
];

export const BLANK: Draft = { slug: '', name: '', spec: { network: NETWORK, machines: [utility, m('node1', 110)], clone: 'linked', autostop_minutes: 120 } };

export const DEFAULT_STARTER = STARTERS[0];
