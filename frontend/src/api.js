import { useEffect, useState } from 'react'

const REQUEST_TIMEOUT = 12_000

export async function assistantTurn(payload, onReply, signal) {
  const response = await fetch('/api/assistant/turn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  })
  if (!response.ok || !response.body) throw new Error('I couldn’t complete that reply. Could you say it again?')
  return readResultStream(response, (event) => {
    if (event.reply !== undefined) onReply?.(event)
  })
}

export async function businessLookup(params, onProgress) {
  const query = new URLSearchParams(params)
  query.set('progress', 'true')
  const response = await fetch(`/api/businesses?${query}`, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok || !response.body) throw new Error('The business listings are unavailable.')
  if (response.headers.get('content-type')?.includes('application/json')) return response.json()
  return readResultStream(response, (event) => {
    if (event.phase) onProgress(event.phase)
  })
}

async function readResultStream(response, onUpdate) {
  const stream = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await stream.read()
      if (done) break
      pending += value
      const records = pending.split('\n')
      pending = records.pop()
      for (const line of records) {
        if (!line) continue
        const event = JSON.parse(line)
        if (event.error) throw new Error(event.error)
        if (event.result) return event.result
        onUpdate(event)
      }
    }
  } finally {
    await stream.cancel().catch(() => {})
    stream.releaseLock()
  }
  throw new Error('The update ended before the result arrived.')
}

export async function api(path, options = {}) {
  const { timeout = REQUEST_TIMEOUT, ...request } = options
  let response
  try {
    response = await fetch(`/api${path}`, {
      ...request,
      signal: request.signal || AbortSignal.timeout(timeout),
      headers: { 'Content-Type': 'application/json', ...request.headers },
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
