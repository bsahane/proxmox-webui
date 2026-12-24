import { useContext } from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { TaskSlot } from '@/lib/exam';

// The page or panel already owns h1/h2, so a document's own headings start one level down.
// Defined once, outside render: a new component type per render would remount every heading and drop keyboard focus.
const heading = (Tag: 'h3' | 'h4' | 'h5' | 'h6', className?: string) =>
  function Heading({ node, children }: JSX.IntrinsicElements['h3'] & ExtraProps) {
    const line = node?.position?.start.line ?? 0;
    const slot = useContext(TaskSlot)?.(line);
    const title = <Tag className={className}>{children}</Tag>;
    return slot ? (
      <div className="note-task" data-line={line}>
        {title}
        {slot}
      </div>
    ) : (
      title
    );
  };

const components: Components = {
  h1: heading('h3', 'note-h1'),
  h2: heading('h4', 'note-h2'),
  h3: heading('h5', 'note-h3'),
  h4: heading('h6'),
  h5: heading('h6'),
  h6: heading('h6'),
  a: ({ href, children }) => (
    <a href={href} target={href?.startsWith('#') ? undefined : '_blank'} rel="noreferrer">
      {children}
    </a>
  ),
};

/** GitHub-flavoured Markdown. Raw HTML in the file is dropped, so an uploaded document can't run scripts. */
export default function MarkdownBody({ text }: { text: string }) {
  return (
    <div className="note-body">
      <Markdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {text}
      </Markdown>
    </div>
  );
}
