import { useId } from 'react';

export function AriaMark({ size = 24 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#85e5ff" />
          <stop offset=".48" stopColor="#a98aff" />
          <stop offset="1" stopColor="#8448fa" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d="M2 34 16 6a4.5 4.5 0 0 1 8 0l14 28h-9L20 15 11 34Z" />
      <path fill="#d6c8ff" d="M20 22q1 7 8 8-7 1-8 8-1-7-8-8 7-1 8-8Z" />
    </svg>
  );
}
