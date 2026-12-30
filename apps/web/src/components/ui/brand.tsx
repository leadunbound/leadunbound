import { MARK_ARROW, MARK_DOT, MARK_RING, PRODUCT_NAME, WORDMARK_LEAD, WORDMARK_UNBOUND, WORDMARK_VIEWBOX } from '@/lib/brand';

const stroke = { fill: 'none', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

/** The mark on its accent tile. It is decoration unless it stands alone, without the wordmark. */
export function BrandMark({ alone = false }: { alone?: boolean }) {
  return (
    <span {...(alone ? { role: 'img', 'aria-label': PRODUCT_NAME } : { 'aria-hidden': true })} className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent text-on-accent">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" stroke="currentColor" {...stroke}>
        <path d={MARK_RING} />
        <path d={MARK_ARROW} />
        <circle {...MARK_DOT} fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

export function Brand() {
  return (
    <span className="inline-flex items-center gap-2">
      <BrandMark />
      <svg role="img" aria-label={PRODUCT_NAME} viewBox={WORDMARK_VIEWBOX} className="h-5 w-auto" {...stroke}>
        <path d={WORDMARK_LEAD} stroke="currentColor" />
        <path d={WORDMARK_UNBOUND} className="stroke-accent" />
      </svg>
    </span>
  );
}
