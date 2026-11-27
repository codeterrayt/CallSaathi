import { useEffect, useState } from 'react'

const REQUEST_TIMEOUT = 12_000

export async function api(path, options = {}) {
  let response
  try {
    response = await fetch(`/api${path}`, {
      ...options,
      signal: options.signal || AbortSignal.timeout(REQUEST_TIMEOUT),
      headers: { 'Content-Type': 'application/json', ...options.headers },
    })
  } catch {
    throw new Error('The call service is unreachable. Check the backend and try again.')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const detail = body?.detail
    const message = Array.isArray(detail)
      ? detail.map((issue) => issue.msg).filter(Boolean).join(' ')
      : detail
    throw Object.assign(new Error(typeof message === 'string' && message ? message : 'The call service could not complete this request.'), { status: response.status })
  }
  if (response.status === 204) return null
  return response.json()
}

export function useJobStream(jobId, finished, onSnapshot) {
  const [connection, setConnection] = useState('connecting')

  useEffect(() => {
    if (!jobId || finished) return

    let active = true
    let socket
    let retryTimer
    let timeout
    let attempt = 0
    const path = `/jobs/${encodeURIComponent(jobId)}`

    function accept(snapshot) {
      if (active && snapshot?.id === jobId) onSnapshot(snapshot)
    }

    function recover() {
      if (!active) return
      setConnection('reconnecting')
      const staleSocket = socket
      api(path).then((snapshot) => {
        if (socket === staleSocket) accept(snapshot)
      }).catch(() => {})
      const delay = Math.min(500 * (2 ** attempt), 8_000)
      attempt += 1
      retryTimer = setTimeout(connect, delay)
    }

    function connect() {
      if (!active) return
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      try {
        socket = new WebSocket(`${protocol}//${window.location.host}/ws${path}`)
      } catch {
        recover()
        return
      }
      const current = socket
      timeout = setTimeout(() => current.close(), 5_000)
      current.addEventListener('message', (event) => {
        try {
          const snapshot = JSON.parse(event.data)
          if (!active || snapshot?.id !== jobId) return
          clearTimeout(timeout)
          attempt = 0
          setConnection('streaming')
          accept(snapshot)
        } catch {
          current.close()
        }
      })
      current.addEventListener('error', () => current.close())
      current.addEventListener('close', () => {
        clearTimeout(timeout)
        recover()
      })
    }

    setConnection('connecting')
    connect()

    return () => {
      active = false
      clearTimeout(retryTimer)
      clearTimeout(timeout)
      socket?.close()
    }
  }, [jobId, finished, onSnapshot])

  return connection
}
