import { SiteNav } from './SiteNav'

/** The masthead: the logo on the left, the sections and the report button on the right. */
export function SiteHeader() {
  return (
    <header role="banner" className="site-header">
      <SiteNav />
    </header>
  )
}
