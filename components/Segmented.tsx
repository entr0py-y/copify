'use client';

import type { CSSProperties } from 'react';

type Option<T extends string> = { value: T; label: string };

/** A pill switch whose white indicator slides to the chosen option. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'md',
  variant = 'pill',
  disabled = false,
}: {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  size?: 'md' | 'sm';
  /** tabs: quiet text tabs with an underline, for a choice inside another. */
  variant?: 'pill' | 'tabs';
  disabled?: boolean;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  );

  return (
    <div
      className={`seg${size === 'sm' ? ' seg--sm' : ''}${variant === 'tabs' ? ' seg--tabs' : ''}`}
      role="radiogroup"
      aria-label={label}
      style={{ '--n': options.length, '--i': index } as CSSProperties}
    >
      <span className="seg-indicator" aria-hidden />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className="seg-option"
          onClick={() => onChange(o.value)}
          disabled={disabled}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
