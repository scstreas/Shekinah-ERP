import { useState } from 'react'
import {
  ArrowLeft, ArrowRight, CircleAlert, Eye, EyeOff, Info, LockKeyhole, Mail, ShieldCheck, UserRound,
} from 'lucide-react'
import {
  AuthError, MissingIdentityError, acceptInvite, login, requestPasswordRecovery, updateUser,
} from '../lib/auth.js'
import { BrandPanel } from './Brand.jsx'

function AuthLayout({ kicker, title, intro, children }) {
  return (
    <div className="login-layout">
      <BrandPanel />
      <main className="login-main">
        <div className="login-content">
          <header className="login-heading">
            <div className="login-kicker"><p className="eyebrow">{kicker}</p></div>
            <h1>{title}</h1>
            {intro && <p>{intro}</p>}
          </header>
          {children}
        </div>
        <footer className="login-footer">
          <span>© Shekinah Christian School</span>
          <span><ShieldCheck size={15} aria-hidden="true" /> Staff portal</span>
        </footer>
      </main>
    </div>
  )
}

function Field({ id, label, icon: Icon, error, children }) {
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <div className="input-wrap">
        <Icon className="field-icon" size={18} aria-hidden="true" />
        {children}
      </div>
      {error && <p id={`${id}-error`} className="field-error" role="alert"><CircleAlert size={14} aria-hidden="true" />{error}</p>}
    </div>
  )
}

function PasswordInput({ id, value, onChange, autoComplete, invalid, placeholder }) {
  const [visible, setVisible] = useState(false)
  return (
    <>
      <input
        id={id} type={visible ? 'text' : 'password'} autoComplete={autoComplete} value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} required aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined} className="has-toggle"
      />
      <button className="visibility-button" type="button" onClick={() => setVisible((v) => !v)} aria-label={visible ? 'Hide password' : 'Show password'}>
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </>
  )
}

function Notice({ tone = 'info', children }) {
  if (!children) return null
  return (
    <p className={`form-notice ${tone === 'error' ? 'is-error' : ''}`} role={tone === 'error' ? 'alert' : 'status'}>
      {tone === 'error' ? <CircleAlert size={17} aria-hidden="true" /> : <Info size={17} aria-hidden="true" />}
      {children}
    </p>
  )
}

function describeError(error) {
  if (error instanceof MissingIdentityError) return 'Sign-in isn’t available on this site yet. Please contact the school office.'
  if (error instanceof AuthError) {
    if (error.status === 401 || error.status === 400) return 'That email and password don’t match. Please try again.'
    if (error.status === 429) return 'Too many attempts. Please wait a few minutes and try again.'
    if (error.status === 422) return error.message || 'Please check what you entered.'
    return error.message || 'Something went wrong. Please try again.'
  }
  return 'Something went wrong. Please try again.'
}

export function LoginScreen({ notice, onSuccess }) {
  const [mode, setMode] = useState('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState({})
  const [message, setMessage] = useState(notice ? { tone: 'info', text: notice } : null)
  const [busy, setBusy] = useState(false)

  async function handleLogin(event) {
    event.preventDefault()
    const next = {}
    if (!email.trim()) next.email = 'Enter your email address.'
    if (!password) next.password = 'Enter your password.'
    setErrors(next)
    if (Object.keys(next).length) return
    setBusy(true)
    setMessage(null)
    try {
      await login(email.trim(), password)
      onSuccess()
    } catch (error) {
      setMessage({ tone: 'error', text: describeError(error) })
      setBusy(false)
    }
  }

  async function handleRecovery(event) {
    event.preventDefault()
    if (!email.trim()) { setErrors({ email: 'Enter your email address.' }); return }
    setErrors({})
    setBusy(true)
    setMessage(null)
    try {
      await requestPasswordRecovery(email.trim())
      setMessage({ tone: 'info', text: 'If that email belongs to a staff account, a reset link is on its way. Check your inbox.' })
    } catch (error) {
      setMessage({
        tone: 'error',
        text: error instanceof AuthError && error.status === 429
          ? 'A reset email was sent recently. Check your inbox, or try again in a few minutes.'
          : describeError(error),
      })
    } finally {
      setBusy(false)
    }
  }

  const emailField = (
    <Field id="email" label="Email address" icon={Mail} error={errors.email}>
      <input
        id="email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
        placeholder="you@example.com" value={email} onChange={(e) => { setEmail(e.target.value); setErrors({}) }}
        aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'email-error' : undefined}
      />
    </Field>
  )

  if (mode === 'recover') {
    return (
      <AuthLayout kicker="Employee portal" title="Reset password." intro="Enter your school email and we’ll send you a link to choose a new password.">
        <form className="sign-in-form" onSubmit={handleRecovery} noValidate>
          {emailField}
          <div className="sign-in-actions">
            <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'} <ArrowRight size={18} aria-hidden="true" /></button>
            <Notice tone={message?.tone}>{message?.text}</Notice>
          </div>
        </form>
        <div className="auth-links">
          <button type="button" className="text-button" onClick={() => { setMode('login'); setMessage(null) }}>
            <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
          </button>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout kicker="Employee portal" title="Welcome back." intro="Sign in with the email address the school invited you with.">
      <form className="sign-in-form" onSubmit={handleLogin} noValidate>
        {emailField}
        <Field id="password" label="Password" icon={LockKeyhole} error={errors.password}>
          <PasswordInput
            id="password" value={password} autoComplete="current-password" placeholder="Your password"
            onChange={(v) => { setPassword(v); setErrors({}) }} invalid={Boolean(errors.password)}
          />
        </Field>
        <div className="sign-in-actions">
          <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={18} aria-hidden="true" /></button>
          <Notice tone={message?.tone}>{message?.text}</Notice>
        </div>
      </form>
      <div className="auth-links">
        <button type="button" className="text-button" onClick={() => { setMode('recover'); setMessage(null) }}>Forgot your password?</button>
        <p>New staff member? Ask the school office for an invitation.</p>
      </div>
    </AuthLayout>
  )
}

/** Shown after an invite link (choose name + password) or a password-reset link (new password). */
export function SetPasswordScreen({ mode, token, onDone, onCancel }) {
  const invite = mode === 'invite'
  const schoolInvite = mode === 'school-invite'
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState({})
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    const next = {}
    if (invite && !name.trim()) next.name = 'Enter your name.'
    if (password.length < 8) next.password = 'Use at least 8 characters.'
    else if (schoolInvite && new TextEncoder().encode(password).length > 72) next.password = 'Choose a shorter password.'
    else if (password !== confirm) next.confirm = 'Passwords don’t match.'
    setErrors(next)
    if (Object.keys(next).length) return
    setBusy(true)
    setMessage(null)
    try {
      if (schoolInvite) {
        const response = await fetch('/employee-invite/accept', {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, password }),
        })
        if (!response.ok) {
          const problem = await response.json().catch(() => ({}))
          setMessage(problem.error || 'The account couldn’t be set up. Please try again.')
          setBusy(false)
          return
        }
      } else if (invite) {
        await acceptInvite(token, password)
        await updateUser({ data: { full_name: name.trim() } }).catch(() => null)
      } else {
        await updateUser({ password })
      }
      onDone()
    } catch (error) {
      setMessage(
        error instanceof AuthError && (error.status === 404 || error.status === 401)
          ? 'This link has expired or was already used. Ask the school office for a new invitation.'
          : describeError(error),
      )
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      kicker={invite || schoolInvite ? 'Welcome to the team' : 'Account recovery'}
      title={invite || schoolInvite ? 'Set up your account.' : 'Choose a new password.'}
      intro={invite ? 'Tell us your name and choose a password. You’ll use it to sign in from any device.'
        : schoolInvite ? 'Choose a password for your staff account. You’ll sign in with the email address that received this invitation.'
          : 'Pick a new password for your staff account.'}
    >
      <form className="sign-in-form" onSubmit={handleSubmit} noValidate>
        {invite && (
          <Field id="full-name" label="Your name" icon={UserRound} error={errors.name}>
            <input id="full-name" autoComplete="name" value={name} placeholder="First and last name"
              onChange={(e) => { setName(e.target.value); setErrors({}) }} aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'full-name-error' : undefined} />
          </Field>
        )}
        <Field id="new-password" label="New password" icon={LockKeyhole} error={errors.password}>
          <PasswordInput id="new-password" value={password} autoComplete="new-password" placeholder="At least 8 characters"
            onChange={(v) => { setPassword(v); setErrors({}) }} invalid={Boolean(errors.password)} />
        </Field>
        <Field id="confirm-password" label="Confirm password" icon={LockKeyhole} error={errors.confirm}>
          <PasswordInput id="confirm-password" value={confirm} autoComplete="new-password" placeholder="Type it again"
            onChange={(v) => { setConfirm(v); setErrors({}) }} invalid={Boolean(errors.confirm)} />
        </Field>
        <div className="sign-in-actions">
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? 'Saving…' : invite || schoolInvite ? 'Set up account' : 'Save password'} <ArrowRight size={18} aria-hidden="true" />
          </button>
          <Notice tone="error">{message}</Notice>
        </div>
      </form>
      {onCancel && (
        <div className="auth-links">
          <button type="button" className="text-button" onClick={onCancel} disabled={busy}>
            <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
          </button>
        </div>
      )}
    </AuthLayout>
  )
}

export function LoadingScreen({ label = 'Loading…' }) {
  return (
    <div className="loading-screen" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}
