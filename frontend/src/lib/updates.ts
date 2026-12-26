import { useQuery } from '@tanstack/react-query';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { Audience, PostKind, Student } from '@/types/proxmox';

export const POST_KIND: Record<PostKind, string> = { announcement: 'Announcement', article: 'Article' };

/** Announcements and articles for this account; polled so a new one shows up by itself. */
export function useUpdates() {
  const username = useAuthStore((s) => s.username);
  return useQuery({ queryKey: ['updates', username], queryFn: () => proxmoxApi.updates(), enabled: username !== null, refetchInterval: 60_000 });
}

/** Personal alerts for this account (exam grades, doubt replies, class & fee reminders, low points). */
export function useNotifications() {
  const username = useAuthStore((s) => s.username);
  return useQuery({ queryKey: ['my-notifications', username], queryFn: () => proxmoxApi.myNotifications(), enabled: username !== null, refetchInterval: 60_000 });
}

export const formatDay = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export const inAudience = (a: Audience, s: Student) => a.everyone || a.cohorts.includes(s.cohort) || a.userids.includes(s.userid);

/** Same rule as the backend: messages go only to accounts that can sign in right now. */
export const isActive = (s: Student) => s.enabled && (!s.expire || s.expire * 1000 > Date.now());

export function describeAudience(a: Audience): string {
  if (a.everyone) return 'Everyone';
  const parts = [...a.cohorts.slice(0, 2)];
  if (a.cohorts.length > 2) parts.push(plural(a.cohorts.length - 2, 'more cohort'));
  if (a.userids.length) parts.push(a.userids.length === 1 ? a.userids[0].replace(/@pve$/, '') : plural(a.userids.length, 'student'));
  return parts.join(', ') || 'Nobody yet';
}

/** The WhatsApp gateway and its numbers, for admin pages. */
export const useWhatsApp = () => useQuery({ queryKey: ['whatsapp'], queryFn: () => proxmoxApi.whatsapp(), refetchInterval: 30_000 });
