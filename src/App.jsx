import { useCallback, useEffect, useRef, useState } from 'react'
import { AUTH_EVENTS, getUser, handleAuthCallback, logout, onAuthChange } from './lib/auth.js'
import { LoadingScreen, LoginScreen, SetPasswordScreen } from './components/AuthScreens.jsx'
import Portal from './components/Portal.jsx'
import PhoneApp from './phone/PhoneApp.jsx'
import { api } from './lib/api.js'
import { INVITATION_HASH_KEY } from './lib/invitation.js'
import { looksLikePhone, preferredView, rememberView, viewFromPath } from './lib/view.js'

export default function App() {
  const [state, setState] = useState({ phase: 'loading' })
  const [schoolInvite] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get(INVITATION_HASH_KEY))
  const phaseRef = useRef(state.phase)
  phaseRef.current = state.phase
  // 'phone' (the phone app at /app) or 'full' (the full timecard portal at /).
  const [view, setView] = useState(viewFromPath)
  const viewRef = useRef(view)
  viewRef.current = view

  const switchView = useCallback((next, { replace = false, remember = true } = {}) => {
    if (remember) rememberView(next)
    const path = next === 'phone' ? '/app' : '/'
    if (window.location.pathname !== path) window.history[replace ? 'replaceState' : 'pushState'](null, '', path)
    setView(next)
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    const onPop = () => setView(viewFromPath())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const loadPortal = useCallback(async () => {
    try {
      const me = await api('GET', '/api/me')
      // Staff signing in on a phone get the phone app, unless they've chosen the full timecard.
      if (viewRef.current === 'full' && !me.user.isAdmin && looksLikePhone() && preferredView() !== 'full') {
        switchView('phone', { replace: true, remember: false })
      }
      setState({ phase: 'portal', me })
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        await logout().catch(() => null)
        setState({ phase: 'login', notice: error.status === 403 ? error.message : 'Please sign in again.' })
      } else {
        setState({ phase: 'error', message: error.message })
      }
    }
  }, [switchView])

  // Called from the login form and from the login event; whichever comes first wins.
  const enterPortal = useCallback(() => {
    if (phaseRef.current !== 'login') return
    phaseRef.current = 'loading'
    setState({ phase: 'loading' })
    loadPortal()
  }, [loadPortal])

  useEffect(() => {
    let cancelled = false

    async function start() {
      if (schoolInvite) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search)
        return setState({ phase: 'set-password', mode: 'school-invite', token: schoolInvite })
      }
      // Process invite, password-reset and confirmation links (they arrive as a URL hash).
      try {
        const result = await handleAuthCallback()
        if (cancelled) return
        if (result?.type === 'invite') return setState({ phase: 'set-password', mode: 'invite', token: result.token })
        if (result?.type === 'recovery') return setState({ phase: 'set-password', mode: 'recovery' })
      } catch {
        if (!cancelled) return setState({ phase: 'login', notice: 'That link has expired or was already used. Sign in, or ask the school office for a new one.' })
      }

      const user = await getUser()
      if (cancelled) return
      if (user) loadPortal()
      else setState({ phase: 'login' })
    }

    start()
    const unsubscribe = onAuthChange((event) => {
      // The set-password screen loads the portal itself once the new password is saved.
      if (event === AUTH_EVENTS.LOGIN) enterPortal()
      if (event === AUTH_EVENTS.LOGOUT && phaseRef.current !== 'set-password') setState({ phase: 'login' })
    })
    return () => { cancelled = true; unsubscribe() }
  }, [loadPortal, enterPortal, schoolInvite])

  async function handleLogout() {
    await logout().catch(() => null)
    setState({ phase: 'login' })
  }

  switch (state.phase) {
    case 'loading':
      return <LoadingScreen />
    case 'login':
      return <LoginScreen notice={state.notice} onSuccess={enterPortal} />
    case 'set-password':
      return (
        <SetPasswordScreen
          mode={state.mode}
          token={state.token}
          onCancel={state.mode === 'school-invite' ? () => setState({ phase: 'login' }) : undefined}
          onDone={() => {
            if (state.mode === 'school-invite') {
              setState({ phase: 'login', notice: 'Your account is ready. Sign in with the email address that received your invitation.' })
            } else {
              setState({ phase: 'loading' })
              loadPortal()
            }
          }}
        />
      )
    case 'error':
      return (
        <div className="loading-screen">
          <p>{state.message}</p>
          <button className="secondary-button" type="button" onClick={() => { setState({ phase: 'loading' }); loadPortal() }}>Try again</button>
        </div>
      )
    default:
      return view === 'phone'
        ? <PhoneApp me={state.me} onLogout={handleLogout} onProfileChange={loadPortal} onFullSite={() => switchView('full')} />
        : <Portal me={state.me} onLogout={handleLogout} onProfileChange={loadPortal} onPhoneApp={() => switchView('phone')} />
  }
}
