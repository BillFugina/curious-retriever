import { Component, type ReactNode } from 'react'
import { Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'

/**
 * Catches a page that fails to draw, so nobody is left on a blank one. It says
 * nothing about what failed or what was on the page, which may be private.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidMount() {
    window.addEventListener('popstate', this.retry)
  }

  componentWillUnmount() {
    window.removeEventListener('popstate', this.retry)
  }

  /** Going back or forward draws whatever is there now. */
  retry = () => {
    if (this.state.failed) this.setState({ failed: false })
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <Screen place="failed" dog="small" title="Something went wrong" hint="Anything you saved is safe.">
        <Button onClick={() => window.location.reload()}>Try again</Button>
        {/* A full load, so nothing is carried over from the page that failed. */}
        <Button variant="link" onClick={() => window.location.assign('/')}>
          Go to your start page
        </Button>
      </Screen>
    )
  }
}
