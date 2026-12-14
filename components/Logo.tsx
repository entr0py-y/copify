// Copify mark: an outlined square with a solid copy offset in front of it.
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" stroke="var(--ink)" strokeWidth="1.75" />
      <rect
        className="logo-front"
        x="11"
        y="11"
        width="18"
        height="18"
        rx="5"
        fill="var(--ink)"
        stroke="var(--paper)"
        strokeWidth="2.5"
        paintOrder="stroke"
      />
    </svg>
  );
}
