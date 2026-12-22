import Link from 'next/link'
import { formatNumber } from '@/lib/format'

/**
 * Pages of a list: the next page as the main button, then the earlier page
 * and the page numbers. Pages keep a stable order, so a page can be cited.
 */
export function Pagination({ page, pages, hrefFor }: { page: number; pages: number; hrefFor: (page: number) => string }) {
  if (pages <= 1) return null
  const nums = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages))
  const sorted = [...nums].sort((a, b) => a - b)
  return (
    <nav aria-label="Pages" className="pager">
      {page < pages ? (
        <Link className="pill pill-outline" href={hrefFor(page + 1)} rel="next">
          Next page
        </Link>
      ) : null}
      {page > 1 ? (
        <Link className="link link-sm" href={hrefFor(page - 1)} rel="prev">
          Previous page
        </Link>
      ) : null}
      <span className="pages tabular">
        {sorted.map((n, i) => (
          <span key={n} className="flex items-center gap-4">
            {i > 0 && n - sorted[i - 1]! > 1 ? <span aria-hidden="true">…</span> : null}
            {n === page ? (
              <span aria-current="page">{formatNumber(n)}</span>
            ) : (
              <Link href={hrefFor(n)} aria-label={`Page ${n}`}>
                {formatNumber(n)}
              </Link>
            )}
          </span>
        ))}
      </span>
    </nav>
  )
}
