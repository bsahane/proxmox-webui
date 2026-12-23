import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// The page or panel already owns h1/h2, so a document's own headings start one level down.
const components: Components = {
  h1: ({ children }) => <h3 className="note-h1">{children}</h3>,
  h2: ({ children }) => <h4 className="note-h2">{children}</h4>,
  h3: ({ children }) => <h5 className="note-h3">{children}</h5>,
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
