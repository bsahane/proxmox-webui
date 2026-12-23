import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AudiencePicker } from '@/components/audience';
import { Button } from '@/components/ui/button';
import { inAudience, isActive, plural, useWhatsApp } from '@/lib/updates';
import { pushToast } from '@/lib/ui-store';
import { Alert, Loading } from '@/pages/Admin';
import { Modal } from '@/pages/AdminStudents';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Audience } from '@/types/proxmox';

const MAX_TEXT = 3500; // same limit as the backend
const SECONDS_EACH = 5; // the backend sends one message per number every 5 s

export interface ComposeStart {
  text: string;
  audience: Audience;
}

/** Write one WhatsApp message. `start` opens it with a text and audience filled in; null keeps it closed. */
export function ComposeWhatsApp({ start, onClose, onSent }: { start: ComposeStart | null; onClose: () => void; onSent?: () => void }) {
  return (
    <Modal open={start !== null} onOpenChange={(o) => !o && onClose()} title="New WhatsApp message">
      {start && <ComposeForm start={start} onClose={onClose} onSent={onSent} />}
    </Modal>
  );
}

function ComposeForm({ start, onClose, onSent }: { start: ComposeStart; onClose: () => void; onSent?: () => void }) {
  const qc = useQueryClient();
  const wa = useWhatsApp();
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => proxmoxApi.contacts() });
  const [audience, setAudience] = useState(start.audience);
  const [text, setText] = useState(start.text);
  const [picked, setPicked] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);

  const ready = (wa.data?.numbers ?? []).filter((n) => n.status === 'ready' && n.on);
  const numberId = ready.some((n) => n.id === picked) ? picked : (ready[0]?.id ?? '');
  const send = useMutation({
    mutationFn: () => proxmoxApi.sendWhatsApp({ ...audience, numberId, text }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['whatsapp-messages'] });
      pushToast({ title: `Sending to ${plural(r.queued, 'student')}`, detail: 'Follow it under Admin, WhatsApp', tone: 'ok' });
      onSent?.();
      onClose();
    },
  });

  const error = wa.error ?? students.error ?? cohorts.error ?? contacts.error;
  if (error) return <Alert>{explain(error)}</Alert>;
  if (!wa.data || !students.data || !cohorts.data || !contacts.data) return <Loading>Loading students and numbers…</Loading>;
  if (!ready.length)
    return (
      <p className="text-sm text-ink-2">
        {wa.data.error ?? 'No WhatsApp number is connected.'}{' '}
        <Link to="/admin/whatsapp" onClick={onClose} className="text-accent-ink underline underline-offset-2">
          Open WhatsApp settings
        </Link>
      </p>
    );

  const people = students.data.filter((s) => isActive(s) && inAudience(audience, s));
  const reachable = people.filter((s) => contacts.data[s.userid]?.phone && !contacts.data[s.userid].opted_out);
  const missing = people.length - reachable.length;
  const minutes = Math.ceil((reachable.length * SECONDS_EACH) / 60);

  const insertName = () => {
    const el = box.current;
    const at = el?.selectionStart ?? text.length;
    setText(`${text.slice(0, at)}{name}${text.slice(el?.selectionEnd ?? at)}`);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + 6, at + 6);
    });
  };

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate();
      }}
    >
      <div>
        <label htmlFor="wa-from" className="field-label">
          Send from
        </label>
        <select id="wa-from" className="field" value={numberId} onChange={(e) => setPicked(e.target.value)}>
          {ready.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
              {n.phone && ` (+${n.phone})`}
            </option>
          ))}
        </select>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <label htmlFor="wa-text" className="text-sm font-medium">
            Message
          </label>
          <Button type="button" size="sm" variant="ghost" onClick={insertName}>
            Insert first name
          </Button>
        </div>
        <textarea ref={box} id="wa-text" className="field min-h-36 resize-y" maxLength={MAX_TEXT} required value={text} onChange={(e) => setText(e.target.value)} />
        <p className="mt-1 text-xs text-ink-2">
          <span className="data">{'{name}'}</span> becomes each student’s first name. *Stars* make text bold in WhatsApp.
        </p>
      </div>

      <AudiencePicker label="Send to" value={audience} onChange={setAudience} cohorts={cohorts.data} students={students.data} />

      {send.isError && <Alert>{explain(send.error)}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-line pt-4">
        <p className="basis-full text-sm text-ink-2" aria-live="polite">
          {reachable.length > 0 && `Takes about ${plural(minutes, 'minute')}.`}
          {missing > 0 && <span className="block text-warn-ink">{plural(missing, 'student')} can’t get it: no number, or messages stopped.</span>}
        </p>
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={send.isPending || !text.trim() || !reachable.length}>
          {send.isPending && <Loader2 className="animate-spin" />}
          {reachable.length ? `Send to ${plural(reachable.length, 'student')}` : 'Send'}
        </Button>
      </div>
    </form>
  );
}
