'use client';

import { forwardRef, useId, type InputHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
}

const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className = '', label, id, ...props }, ref) => {
    const generatedId = useId();
    const inputId = id || (label ? `${generatedId}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : undefined);
    return (
      <div className="flex flex-col gap-2">
        {label && (
          <label
            htmlFor={inputId}
            className="font-display text-[11px] font-medium uppercase tracking-[0.16em] text-ink-400"
          >
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={`w-full px-4 py-2.5 bg-input-bg border-2 border-input-border rounded text-foreground font-body placeholder:text-ink-300 placeholder:italic focus:outline-none focus:border-accent transition-colors ${className}`}
          {...props}
        />
      </div>
    );
  }
);
Input.displayName = 'Input';

export { Input };
