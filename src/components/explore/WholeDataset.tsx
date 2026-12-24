import Link from 'next/link'
import type { ReactNode } from 'react'
import { SITE } from '@/lib/site'

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="menu-group">
      <p className="menu-group-title">{title}</p>
      {children}
    </div>
  )
}

/** A download whose full name starts with its visible words, so speech input can say what it sees. */
function File({ href, label, name }: { href: string; label: string; name?: string }) {
  return (
    <a href={href} className="menu-item" download aria-label={name}>
      {label}
    </a>
  )
}

/**
 * "Download the entire data set" (DECISIONS.md, item 119): every published record, whatever the
 * filters below, in the formats the results export to. Part of the record is downloaded from the
 * results' Export menu, in the columns and order chosen there. A <details> menu like Export, so it
 * opens without JavaScript; DismissMenus closes it on Escape or a press outside it.
 */
export function WholeDataset() {
  return (
    <details className="tool-menu whole-dataset no-print">
      <summary className="pill pill-outline">Download entire data set</summary>
      <div className="menu-panel">
        <Group title="Every published record, every column">
          <File href="/incidents/download?v=1,2,3" label="CSV" name="CSV file of every published record" />
          <File href="/incidents/download/xlsx?v=1,2,3" label="Excel (.xlsx)" name="Excel (.xlsx) file of every published record" />
          <File href="/incidents/download/json?v=1,2,3" label="JSON" name="JSON file of every published record" />
          <File href="/incidents/download/geojson?v=1,2,3" label="GeoJSON (map points)" name="GeoJSON (map points) of every published record" />
        </Group>
        <Group title="Verified records only (V2 and V3)">
          <File href="/incidents/download?v=2,3" label="CSV" name="CSV file of the verified records" />
          <File href="/incidents/download/xlsx?v=2,3" label="Excel (.xlsx)" name="Excel (.xlsx) file of the verified records" />
        </Group>
        <Group title="More">
          <File href="/incidents/download/states?v=1,2,3" label="Totals by state (CSV)" />
          <Link href="/methodology#data" className="menu-item">
            Versioned releases, checksums, citation and data dictionary
          </Link>
        </Group>
        <p className="menu-note">
          Free to download and reuse with a citation ({SITE.dataLicense.name}). For part of the record, filter it below and use Export: it keeps your columns,
          order and charts.
        </p>
      </div>
    </details>
  )
}
