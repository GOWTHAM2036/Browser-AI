import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useBrowserStore } from '../../store/browserStore';

export function SafeMarkdown({ content }: { content: string }) {
  return (
    <div className="aria-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) => {
            if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
            return (
              <a href={href} onClick={event => {
                event.preventDefault();
                void useBrowserStore.getState().addTab(href);
              }}>
                {children}
              </a>
            );
          },
          table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
