import { useEffect, useState, type ReactNode } from 'react';

const initialWidth = 368;
const minWidth = 300;
const maxWidth = 640;
const clamp = (width: number) => Math.max(minWidth, Math.min(maxWidth, width));

export function PanelFrame({ left, children }: { left: boolean; children: ReactNode }) {
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem('aria.panelWidth')) || initialWidth));

  useEffect(() => {
    const timer = setTimeout(() => localStorage.setItem('aria.panelWidth', String(width)), 200);
    return () => clearTimeout(timer);
  }, [width]);

  return (
    <aside
      aria-label="Aria assistant"
      className={`assistant-frame relative shrink-0 flex flex-col h-full bg-[var(--panel)] text-zinc-100 border-[var(--line)] ${left ? 'border-r' : 'border-l'}`}
      style={{ width, maxWidth: 'min(100%, max(300px, 55vw))' }}
    >
      <div
        role="separator"
        aria-label="Resize assistant"
        aria-orientation="vertical"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize · Double-click to reset"
        className={`absolute inset-y-0 z-10 w-1.5 touch-none cursor-col-resize hover:bg-violet-400/40 ${left ? 'right-0' : 'left-0'}`}
        onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            setWidth(clamp(left ? event.clientX : window.innerWidth - event.clientX));
          }
        }}
        onDoubleClick={() => setWidth(initialWidth)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const grow = (event.key === 'ArrowRight') === left;
          setWidth(clamp(event.currentTarget.parentElement!.offsetWidth + (grow ? 16 : -16)));
        }}
      />
      {children}
    </aside>
  );
}
