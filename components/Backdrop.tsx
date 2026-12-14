// Abstract background shapes in the page palette. Decorative only.
export function Backdrop() {
  return (
    <div className="backdrop" aria-hidden>
      {/* Soft filled circle, top left */}
      <svg className="bd bd-sun" viewBox="0 0 400 400">
        <circle cx="200" cy="200" r="200" fill="var(--paper-deep)" />
      </svg>

      {/* Concentric rings, bottom right */}
      <svg className="bd bd-rings" viewBox="0 0 400 400" fill="none" stroke="var(--beige-deep)" strokeWidth="1">
        <circle cx="200" cy="200" r="199" />
        <circle cx="200" cy="200" r="150" />
        <circle cx="200" cy="200" r="101" />
      </svg>

      {/* Half disc, right edge */}
      <svg className="bd bd-half" viewBox="0 0 200 400">
        <path d="M200 0a200 200 0 0 0 0 400z" fill="var(--beige)" />
      </svg>

      {/* Dot grid, bottom left */}
      <svg className="bd bd-dots" viewBox="0 0 120 120" fill="var(--beige-deep)">
        {Array.from({ length: 36 }, (_, i) => (
          <circle key={i} cx={10 + (i % 6) * 20} cy={10 + Math.floor(i / 6) * 20} r="1.6" />
        ))}
      </svg>

      {/* Hairline and a single ink dot */}
      <svg className="bd bd-line" viewBox="0 0 600 600" fill="none">
        <path d="M0 600L600 0" stroke="var(--beige-deep)" strokeWidth="1" />
      </svg>
      <span className="bd bd-ink" />
    </div>
  );
}
