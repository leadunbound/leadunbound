import type { ButtonHTMLAttributes } from 'react';

const variants = {
  primary: 'border-accent bg-accent text-on-accent enabled:hover:brightness-110',
  secondary: 'border-control bg-surface text-fg enabled:hover:bg-canvas',
  danger: 'border-danger bg-surface text-danger enabled:hover:bg-canvas',
  ghost: 'border-transparent bg-transparent text-fg enabled:hover:bg-canvas',
} as const;

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants };

export function Button({ variant = 'primary', className = '', type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-control border px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${variants[variant]} ${className}`}
      {...props}
    />
  );
}
