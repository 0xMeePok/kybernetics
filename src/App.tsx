import { Suspense } from 'react'
import { pageComponent } from './pages.ts'
import { usePage } from './route.ts'

function Page() {
  const page = usePage()
  // The same component every time for a page (pages.ts keeps it), so it's never recreated.
  const Shown = pageComponent(page)
  // Pictures and Screens share their code but not what is picked on them.
  // oxlint-disable-next-line react/static-components
  if (page === 'screens') return <Shown key="screens" page="screens" />
  // oxlint-disable-next-line react/static-components
  return <Shown key={page} />
}

export default function App() {
  // Only pages opened after the first wait here; page changes are transitions, so the page
  // showing stays up instead.
  return (
    <Suspense fallback={<div className="page" aria-busy="true" />}>
      <Page />
    </Suspense>
  )
}
