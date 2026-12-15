import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppProvider } from './context/AppContext'
import { AppShell } from './components/AppShell'
import { CockpitPage } from './pages/CockpitPage'

const AuctionPage = lazy(() => import('./pages/AuctionPage').then((m) => ({ default: m.AuctionPage })))
const MarketThemesPage = lazy(() => import('./pages/MarketThemesPage').then((m) => ({ default: m.MarketThemesPage })))
const StocksPage = lazy(() => import('./pages/StocksPage').then((m) => ({ default: m.StocksPage })))
const ReviewPage = lazy(() => import('./pages/ReviewPage').then((m) => ({ default: m.ReviewPage })))
const WatchlistPage = lazy(() => import('./pages/WatchlistPage').then((m) => ({ default: m.WatchlistPage })))
const ToolboxPage = lazy(() => import('./pages/ToolboxPage').then((m) => ({ default: m.ToolboxPage })))
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })))

function RouteFallback() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="h-16 card" />
      <div className="h-72 card" />
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AppShell>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<CockpitPage />} />
              <Route path="/auction" element={<AuctionPage />} />
              <Route path="/market" element={<MarketThemesPage />} />
              <Route path="/stocks" element={<StocksPage />} />
              <Route path="/review" element={<ReviewPage />} />
              <Route path="/watchlist" element={<WatchlistPage />} />
              <Route path="/toolbox" element={<ToolboxPage />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </AppShell>
      </AppProvider>
    </BrowserRouter>
  )
}
