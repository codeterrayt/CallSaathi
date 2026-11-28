import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, CaretRight, ClockCounterClockwise, X } from '@phosphor-icons/react'
import { api } from './api.js'

const HISTORY_KEY = 'callsaathi.history.v1'
const dateFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
})

function readHistory() {
  try {
    const items = JSON.parse(localStorage.getItem(HISTORY_KEY))
    return Array.isArray(items) ? items : []
  } catch { return [] }
}

export function savedConversation(job, localTurns) {
  const server = job.conversation || []
  const history = readHistory().find((item) => item.id === job.id)?.turns || []
  return [history, localTurns || []].reduce((latest, candidate) => {
    const matches = candidate.length > latest.length &&
      latest.every((turn, index) => turn.role === candidate[index].role && turn.text.trim() === candidate[index].text.trim())
    return matches ? candidate : latest
  }, server)
}

export function archiveConversation(job, turns) {
  if (!job) return []
  const requests = (job.brief || '').split('\n').filter((text) => text.trim()).map((text) => ({ role: 'user', text }))
  const conversation = turns.some((turn) => turn.role === 'user') ? turns : [...requests, ...turns]
  const reconstruction = job.reconstructed_conversation
  if (reconstruction?.length && !conversation.some((turn) => turn.role === 'assistant' && !turn.reconstructed)) {
    const originalRequests = reconstruction.filter((turn) => turn.role === 'user')
    const savedRequests = conversation.filter((turn) => turn.role === 'user')
    if (originalRequests.every((turn, index) => savedRequests[index]?.text === turn.text)) {
      return [...reconstruction, ...savedRequests.slice(originalRequests.length)]
    }
  }
  if (conversation.some((turn) => turn.role === 'assistant') || !job.calls.length) return conversation

  const spoken = (text, phase) => ({ role: 'assistant', text, reconstructed: true, ...(phase && { phase }) })
  const count = job.calls.length
  const { name, locality } = job.request_details || {}
  const lines = [...conversation, spoken(`${count === 1 ? 'I have one number' : `I have ${count} numbers`} to check${name ? ` for ${name}` : ''}${locality ? ` in ${locality}` : ''}.`)]
  if (job.status !== 'completed') return lines

  const offer = job.winner
  if (!offer) {
    const confirmedStock = job.kind === 'pharmacy' && job.calls.some((call) => call.stock_result === 'confirmed')
    return [...lines, spoken(job.stop_requested ? 'The search stopped before a full quote was confirmed.'
      : confirmedStock ? 'A pharmacy confirmed stock. A complete quote was unavailable.'
      : 'The calls ended without a complete quote.', 'results')]
  }
  const price = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(offer.price)
  const item = job.kind === 'pharmacy' ? [offer.quantity, offer.product_name, offer.strength, offer.form].filter(Boolean).join(' ')
    : offer.product_name || name
  const pickup = job.kind === 'pharmacy' && Number.isFinite(offer.pickup_minutes)
    ? (offer.pickup_minutes ? ` Pickup in ${offer.pickup_minutes} minutes.` : ' Ready for pickup.') : ''
  return [...lines, spoken(`${offer.name} confirmed ${item} for ${price}.${pickup}`, 'results')]
}

export function rememberJob(job, turns) {
  if (!job) return
  const item = {
    id: job.id, subject: job.request_details?.name || job.brief, locality: job.request_details?.locality,
    createdAt: job.created_at, status: job.status, count: job.calls.length, demo: job.mode === 'demo' && !job.replay,
  }
  try {
    const items = readHistory()
    const index = items.findIndex((previous) => previous.id === item.id)
    item.turns = turns?.length ? turns : items[index]?.turns
    if (index === -1) items.unshift(item)
    else items[index] = item
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 50)))
  } catch {}
}

export function History({ currentId, onOpen, onClose, onReturnToLive }) {
  const dialog = useRef(null)
  const [featured, setFeatured] = useState(null)
  const local = readHistory()
  const items = [...(featured || []), ...local.filter((item) => !featured?.some(({ id }) => id === item.id))]
  useEffect(() => {
    const element = dialog.current
    element.showModal()
    let active = true
    api('/history/featured').then((items) => {
      if (active) setFeatured(items)
    }).catch(() => { if (active) setFeatured([]) })
    return () => { active = false; element.close() }
  }, [])
  return <dialog className="history-picker" id="search-history" ref={dialog} aria-labelledby="history-heading"
    onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header className="history-header">
      <h2 id="history-heading">History</h2>
      <button className="history-trigger" type="button" aria-label="Close history" onClick={onClose}><X size={17} /></button>
    </header>
    {items.length ? <ul className="history-list">
      {items.map((item) => <li key={item.id}>
        <button type="button" className="history-row" aria-pressed={item.id === currentId} onClick={() => onOpen(item.id)}>
          <ClockCounterClockwise size={20} />
          <span><strong>{item.subject}</strong>
            <small>{[item.locality, item.createdAt && dateFormat.format(new Date(item.createdAt)), item.demo && 'Sample'].filter(Boolean).join(' · ')}</small></span>
          <span className="history-count">{item.count} {item.count === 1 ? 'call' : 'calls'}<CaretRight size={15} /></span>
        </button>
      </li>)}
    </ul> : <p className="history-empty">{featured === null ? 'Loading saved searches…' : 'Your searches will appear here after you start a call.'}</p>}
    {onReturnToLive && <footer className="history-footer">
      <button className="history-trigger" type="button" onClick={onReturnToLive}><ArrowLeft size={16} /> Back to live</button>
    </footer>}
  </dialog>
}
