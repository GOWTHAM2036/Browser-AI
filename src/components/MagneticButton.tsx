import type { ComponentPropsWithoutRef, PointerEvent } from 'react';

type ButtonProps = ComponentPropsWithoutRef<'button'>;

// Measure the stationary button, never the animated label. The pointer can
// reach every edge without losing hover or moving the click target.
function followPointer(event: PointerEvent<HTMLButtonElement>) {
  const button = event.currentTarget;
  if (button.disabled || event.pointerType !== 'mouse' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const { left, top, width, height } = button.getBoundingClientRect();
  const x = Math.max(-5, Math.min(5, (event.clientX - left - width / 2) * 0.16));
  const y = Math.max(-3, Math.min(3, (event.clientY - top - height / 2) * 0.16));
  button.style.setProperty('--pull-x', x + 'px');
  button.style.setProperty('--pull-y', y + 'px');
}

export function MagneticButton({ children, onPointerMove, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      data-magnetic=""
      onPointerMove={event => {
        onPointerMove?.(event);
        if (!event.defaultPrevented) followPointer(event);
      }}
    >
      <span className="magnetic-content">{children}</span>
    </button>
  );
}
