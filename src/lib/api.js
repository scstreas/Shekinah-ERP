import { getAccessToken, refreshSession } from './auth.js'

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

export class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function send(method, path, body) {
  const token = await getAccessToken()
  return fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      'X-Timezone': timeZone,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

/** Calls the timecard API. Refreshes the sign-in token first if it's about to expire. */
export async function api(method, path, body) {
  let res = await send(method, path, body)
  if (res.status === 401) {
    // Token may have expired between the check and the call; force a refresh and retry once.
    await refreshSession().catch(() => null)
    res = await send(method, path, body)
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new ApiError(res.status, data.error || 'Something went wrong. Please try again.')
  }
  const type = res.headers.get('content-type') ?? ''
  return type.includes('application/json') ? res.json() : res
}

export async function download(path, filename) {
  const res = await api('GET', path)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
