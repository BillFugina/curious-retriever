import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import { ErrorBoundary } from '@/components/error-boundary'
import { queryClient } from '@/lib/trpc'
import { Interview } from '@/pages/client/interview'
import { Connect } from '@/pages/connect'
import { Example } from '@/pages/example'
import { Home } from '@/pages/home'
import { Invite } from '@/pages/invite'
import { Agent } from '@/pages/owner/agent'
import { Answer } from '@/pages/owner/answer'
import { NewProject } from '@/pages/owner/new-project'
import { OwnerOnly } from '@/pages/owner/only'
import { Project } from '@/pages/owner/project'
import { OwnerSetPassword } from '@/pages/owner-set-password'
import { OwnerSignIn } from '@/pages/owner-sign-in'
import { OwnerTwoFactor } from '@/pages/owner-two-factor'
import { LinkExpired } from '@/pages/sign-in'
import { Ask } from '@/pages/owner/ask'
import { Request } from '@/pages/owner/request'
import { Try } from '@/pages/try'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <Routes>
            <Route path="/link-expired" element={<LinkExpired />} />
            <Route path="/owner" element={<OwnerSignIn />} />
            <Route path="/owner/set-password" element={<OwnerSetPassword />} />
            <Route path="/owner/two-factor" element={<OwnerTwoFactor />} />
            <Route element={<OwnerOnly />}>
              <Route path="/projects/new" element={<NewProject />} />
              <Route path="/projects/:id" element={<Project />} />
              <Route path="/projects/:id/ask" element={<Ask />} />
              <Route path="/projects/:id/answer/:ref" element={<Answer />} />
              <Route path="/agent" element={<Agent />} />
              <Route path="/requests/:id" element={<Request />} />
            </Route>
            <Route path="/invite" element={<Invite />} />
            <Route path="/try" element={<Try />} />
            <Route path="/example" element={<Example />} />
            <Route path="/connect" element={<Connect />} />
            <Route path="/interview/:id" element={<Interview />} />
            <Route path="*" element={<Home />} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
