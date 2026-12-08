import PicturesPage from './PicturesPage.tsx'
import BoardsPage from './components/boards/BoardsPage.tsx'
import BottlePage from './components/bottle/BottlePage.tsx'
import GuessPage from './components/guess/GuessPage.tsx'
import NearPage from './components/near/NearPage.tsx'
import ShotsPage from './components/shots/ShotsPage.tsx'
import TextPage from './components/text/TextPage.tsx'
import HomePage from './components/home/HomePage.tsx'
import UpdatePage from './components/update/UpdatePage.tsx'
import WifiPage from './components/wifi/WifiPage.tsx'
import { usePage } from './route.ts'

export default function App() {
  const page = usePage()
  // A page of its own each: what is picked on one doesn't carry over to the other.
  if (page === 'home') return <HomePage />
  if (page === 'screens') return <PicturesPage key="screens" page="screens" />
  if (page === 'text') return <TextPage />
  if (page === 'shots') return <ShotsPage />
  if (page === 'forehead') return <GuessPage />
  if (page === 'bottle') return <BottlePage />
  if (page === 'boards') return <BoardsPage />
  if (page === 'proximity') return <NearPage />
  if (page === 'update') return <UpdatePage />
  if (page === 'wifi') return <WifiPage />
  return <PicturesPage key="pictures" />
}
