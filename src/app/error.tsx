'use client'

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="wrap error-page">
      <p className="t-small">Error</p>
      <h1 className="t-display">This page could not load.</h1>
      <p className="t-lede">Something went wrong on our side. Please try again in a moment.</p>
      <p className="actions">
        <button type="button" className="pill pill-primary" onClick={() => reset()}>
          Try again
        </button>
      </p>
    </main>
  )
}
