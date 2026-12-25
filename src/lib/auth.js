// Browser sign-in using Supabase Auth.
import { createClient } from '@supabase/supabase-js'

// Read the link type before the client consumes the URL hash.
const linkParams = new URLSearchParams(window.location.hash.slice(1))
const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const supabase = url && key ? createClient(url, key) : null

export class AuthError extends Error {
  constructor(message, status) { super(message); this.status = status }
}
export class MissingIdentityError extends Error {}
export const AUTH_EVENTS = { LOGIN: 'SIGNED_IN', LOGOUT: 'SIGNED_OUT' }

function auth() {
  if (!supabase) throw new MissingIdentityError('Sign-in is not configured.')
  return supabase.auth
}
async function run(request) {
  const { data, error } = await request
  if (error) throw new AuthError(error.message, error.status)
  return data
}

export const getAccessToken = async () => (supabase ? (await supabase.auth.getSession()).data.session?.access_token : null)
export const getUser = async () => (supabase ? (await supabase.auth.getSession()).data.session?.user ?? null : null)
export const refreshSession = async () => { if (supabase) await run(supabase.auth.refreshSession()) }
export const login = (email, password) => run(auth().signInWithPassword({ email, password }))
export const logout = () => run(auth().signOut())
export const requestPasswordRecovery = (email) => run(auth().resetPasswordForEmail(email, { redirectTo: window.location.origin }))
export const updateUser = (changes) => run(auth().updateUser(changes))
// An invite link has already signed the person in, so only the password needs saving.
export const acceptInvite = (_token, password) => updateUser({ password })

export async function handleAuthCallback() {
  if (linkParams.get('error_description')) throw new AuthError(linkParams.get('error_description'), 401)
  const type = linkParams.get('type')
  if (type !== 'invite' && type !== 'recovery') return null
  if (!(await getUser())) throw new AuthError('Link expired', 401)
  return { type }
}
export function onAuthChange(callback) {
  if (!supabase) return () => {}
  // Deferred: calling Supabase from inside its own listener can deadlock.
  const { data } = supabase.auth.onAuthStateChange((event) => setTimeout(() => callback(event), 0))
  return () => data.subscription.unsubscribe()
}
