'use client';

export type TransferMode = 'text' | 'image';

export function ModeToggle({
  mode,
  onChange,
  disabled = false,
}: {
  mode: TransferMode;
  onChange: (mode: TransferMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="mode-toggle" role="radiogroup" aria-label="What to send">
      {(['text', 'image'] as const).map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          className={`mode-toggle__option${mode === m ? ' mode-toggle__option--active' : ''}`}
          onClick={() => onChange(m)}
          disabled={disabled}
        >
          {m === 'text' ? 'Text' : 'Image'}
        </button>
      ))}
    </div>
  );
}
