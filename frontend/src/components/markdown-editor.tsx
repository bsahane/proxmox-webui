import { Suspense, useState } from 'react';
import { Upload } from 'lucide-react';
import { MarkdownBody } from '@/components/notes';
import { readMarkdownFile } from '@/lib/notes';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Alert } from '@/components/ui/feedback';

export function UploadButton({ label, variant, onFile }: { label: string; variant?: 'primary'; onFile: (f: File) => void }) {
  return (
    <Button asChild variant={variant}>
      <label className="cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
        <Upload aria-hidden /> {label}
        <input
          type="file"
          accept=".md,.markdown,.txt,text/markdown,text/plain"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) onFile(f);
          }}
        />
      </label>
    </Button>
  );
}

/** Write / Preview tabs with a file upload, shared by Notes and Updates. */
export function MarkdownEditor({ title, body, onChange }: { title: string; body: string; onChange: (patch: { title?: string; body: string }) => void }) {
  const [tab, setTab] = useState<'write' | 'preview'>(body ? 'preview' : 'write');
  const [fileError, setFileError] = useState<string | null>(null);
  return (
    <>
      <div className="mb-2 mt-5 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="sm"
          ariaLabel="Editor view"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'write', label: 'Write' },
            { value: 'preview', label: 'Preview' },
          ]}
        />
        <UploadButton
          label={body ? 'Replace from file' : 'Upload Markdown'}
          onFile={(f) =>
            readMarkdownFile(f).then(
              (r) => {
                setFileError(null);
                onChange({ body: r.body, title: title || r.title });
                setTab('preview');
              },
              (e) => setFileError((e as Error).message),
            )
          }
        />
      </div>
      {fileError && <Alert>{fileError}</Alert>}
      {tab === 'write' ? (
        <textarea
          className="field data min-h-[26rem] resize-y text-[0.8125rem] leading-relaxed"
          aria-label="Markdown text"
          spellCheck={false}
          value={body}
          onChange={(e) => onChange({ body: e.target.value })}
        />
      ) : (
        <div className="min-h-[26rem] rounded-md border border-line px-4 py-4">
          {body.trim() ? (
            <Suspense fallback={<p className="text-sm text-ink-2">Opening…</p>}>
              <MarkdownBody text={body} />
            </Suspense>
          ) : (
            <p className="text-sm text-ink-2">Nothing to preview yet.</p>
          )}
        </div>
      )}
      <p className="mt-2 text-xs text-ink-2">Tables, task lists and code blocks work. Images need a full https:// address; HTML is ignored.</p>
    </>
  );
}
