import type { ReactNode } from 'react';
import { cn } from '../../utils/misc';

export function Card({
  title,
  right,
  className,
  children,
}: {
  title?: ReactNode;
  right?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200', className)}>
      {(title || right) && (
        <header className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>}
          {right}
        </header>
      )}
      {children}
    </section>
  );
}
