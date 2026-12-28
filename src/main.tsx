import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import { queryClient } from '@/lib/trpc'
import { Home } from '@/pages/home'
import { OwnerSetPassword } from '@/pages/owner-set-password'
import { OwnerSignIn } from '@/pages/owner-sign-in'
import { OwnerTwoFactor } from '@/pages/owner-two-factor'
import { LinkExpired } from '@/pages/sign-in'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/link-expired" element={<LinkExpired />} />
          <Route path="/owner" element={<OwnerSignIn />} />
          <Route path="/owner/set-password" element={<OwnerSetPassword />} />
          <Route path="/owner/two-factor" element={<OwnerTwoFactor />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
