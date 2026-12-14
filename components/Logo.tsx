// Copify mark: an open "c" with a dot passing through its opening.
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <path
        d="M23.07 8.93A10 10 0 1 0 23.07 23.07"
        stroke="var(--ink)"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <circle className="logo-dot" cx="26" cy="16" r="2.75" fill="var(--ink)" />
    </svg>
  );
}
