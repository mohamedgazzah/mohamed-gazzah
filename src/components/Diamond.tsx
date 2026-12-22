import type { PublicVerificationLevel } from '@/db/enums'

/** The diamond every mark on the site is drawn from: the logo's full stop, turned a little. */
export const DIAMOND_PATH = 'M1 8.4L8.6 1L15 7.6L7.4 15Z'
const HALF_PATH = 'M1 8.4L8.6 1L7.4 15Z'

export type DiamondKind = 'full' | 'half' | 'outline'

/**
 * A diamond, full, half or outlined, in the current text color. Verification
 * levels use all three (V3 full, V2 half, V1 outline), so a level never
 * depends on color alone.
 */
export function Diamond({ kind = 'full', className = '' }: { kind?: DiamondKind; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={`diamond ${className}`}>
      {kind === 'full' ? (
        <path d={DIAMOND_PATH} fill="currentColor" />
      ) : (
        <>
          <path d={DIAMOND_PATH} fill="none" stroke="currentColor" strokeWidth="1.8" />
          {kind === 'half' ? <path d={HALF_PATH} fill="currentColor" /> : null}
        </>
      )}
    </svg>
  )
}

export const VERIFICATION_DIAMOND: Record<PublicVerificationLevel, DiamondKind> = { V3: 'full', V2: 'half', V1: 'outline' }
