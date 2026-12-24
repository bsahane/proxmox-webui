import { Modal } from '@/components/ui/feedback';

const SHORTCUTS: { where: string; keys: { press: string[]; does: string }[] }[] = [
  {
    where: 'Anywhere',
    keys: [
      { press: ['⌘K', 'Ctrl+K'], does: 'Quick jump: open a console, copy an IP, change page' },
      { press: ['?'], does: 'Show these shortcuts' },
      { press: ['Esc'], does: 'Close what’s open, or clear a selection' },
    ],
  },
  { where: 'Lab', keys: [{ press: ['/'], does: 'Filter machines, when you have more than four' }] },
  {
    where: 'Exam',
    keys: [
      { press: ['Alt+1 … Alt+9'], does: 'Switch to that machine' },
      { press: ['←', '→'], does: 'Move between machine tabs, when a tab is focused' },
    ],
  },
];

export function ShortcutsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Keyboard shortcuts">
      <div className="space-y-5 text-sm">
        {SHORTCUTS.map(({ where, keys }) => (
          <section key={where} aria-label={where}>
            <h3 className="font-medium">{where}</h3>
            <dl className="mt-1 divide-y divide-line">
              {keys.map((k) => (
                <div key={k.does} className="flex items-baseline justify-between gap-6 py-2">
                  <dt className="text-ink-2">{k.does}</dt>
                  <dd className="flex shrink-0 gap-1.5">
                    {k.press.map((p) => (
                      <kbd key={p} className="kbd">
                        {p}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="text-ink-2">While you’re typing in a console, every key goes to that machine. Click outside the console first.</p>
      </div>
    </Modal>
  );
}
