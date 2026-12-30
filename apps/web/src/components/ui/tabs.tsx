import Link from 'next/link';

/** Sibling screens. These are links, so each has its own address; on a phone they wrap. */
export function Tabs({ label, items }: { label: string; items: ReadonlyArray<{ href: string; label: string; current: boolean }> }) {
  return (
    <nav aria-label={label} className="border-b border-line">
      <ul className="-mb-px flex flex-wrap gap-x-1 text-sm">
        {items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={item.current ? 'page' : undefined}
              className={`flex min-h-10 items-center border-b-2 px-3 ${item.current ? 'border-accent font-semibold text-accent' : 'border-transparent text-muted hover:border-control hover:text-fg'}`}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
