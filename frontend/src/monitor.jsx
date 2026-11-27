import React, { useEffect, useRef, useState } from 'react'
import {
  CaretDown, CaretRight, CheckCircle, CircleNotch, Clock, Headphones, PhoneCall,
  Play, Receipt, Square, Storefront, Waveform, X, XCircle,
} from '@phosphor-icons/react'

const TERMINAL = new Set(['completed', 'no_answer', 'failed', 'timed_out', 'cancelled'])
const STATUS = { queued: 'Queued', calling: 'Calling', connected: 'Talking', completed: 'Complete', no_answer: 'No answer', failed: 'Failed', timed_out: 'Timed out', cancelled: 'Stopped' }
const CALLBACK = { pending: 'Pending', calling: 'Calling you', completed: 'Callback complete', failed: 'Callback failed', no_answer: 'No answer', simulated: 'Callback simulated', skipped: 'Skipped · offer incomplete', not_requested: 'Not requested', cancelled: 'Cancelled' }

function LiveLine({ text, animate }) {
  const [length, setLength] = useState(() => animate ? 0 : text.length)
  useEffect(() => {
    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLength(text.length)
      return
    }
    const step = Math.max(2, Math.ceil(text.length / 8))
    let count = 0
    const timer = setInterval(() => {
      count = Math.min(count + step, text.length)
      setLength(count)
      if (count === text.length) clearInterval(timer)
    }, 16)
    return () => clearInterval(timer)
  }, [animate, text])
  return <p><span className="sr-only">{text}</span><span aria-hidden="true">{text.slice(0, length)}</span></p>
}

function CallRecording({ jobId, callId, label }) {
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  return <div className="call-recording">
    <strong>{label}</strong>
    <audio key={revision} aria-label={label} controls preload="none" src={`/api/jobs/${jobId}/calls/${callId}/recording`} onError={() => setFailed(true)} />
    {failed && <button className="text-button" type="button" onClick={() => { setFailed(false); setRevision((count) => count + 1) }}>Retry recording</button>}
  </div>
}

function Transcript({ call, ongoing, expanded, onToggle }) {
  const transcript = call?.transcript || []
  const transcriptRef = useRef(null)
  const turnsRef = useRef(null)
  const followsLatest = useRef(true)
  const initialCount = useRef(transcript.length)
  const lastUpdate = call?.transcript_updated_at
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!ongoing || !expanded || !lastUpdate) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [ongoing, expanded, lastUpdate])

  useEffect(() => {
    const view = transcriptRef.current
    const turns = turnsRef.current
    if (!expanded || !view || !turns) return
    function follow() {
      if (followsLatest.current) view.scrollTop = view.scrollHeight
    }
    follow()
    const resize = new ResizeObserver(follow)
    resize.observe(turns)
    return () => resize.disconnect()
  }, [expanded, transcript.length === 0])

  if (!call) return null

  return <div className="transcript-area">
    <button className="transcript-toggle" type="button" aria-expanded={expanded} aria-controls="active-transcript" onClick={onToggle}>
      <span><Headphones size={17} /> {ongoing ? 'Live transcript' : 'Transcript'}</span>
      <span>{transcript.length} turns {expanded ? <CaretDown size={15} /> : <CaretRight size={15} />}</span>
    </button>
    <div id="active-transcript" hidden={!expanded}>
    {!transcript.length && <p className="no-transcript">{ongoing ? 'Waiting for Sarvam’s first transcript update.' : 'No conversation transcript is available for this call.'}</p>}
    {ongoing && lastUpdate && <p className="no-transcript">
      Last update {Math.max(0, Math.floor((now - Date.parse(lastUpdate)) / 1000))}s ago
    </p>}
    {transcript.length > 0 && <div className="transcript-log" ref={transcriptRef} role="log" aria-label={`Transcript for ${call.name}`} tabIndex={0} onScroll={(event) => {
      const log = event.currentTarget
      followsLatest.current = log.scrollHeight - log.scrollTop - log.clientHeight <= 24
    }}>
      <div ref={turnsRef} className="transcript-turns">
      {transcript.map(({ role, text }, index) => <div className={`transcript-turn ${role === 'agent' ? 'turn-agent' : 'turn-pharmacy'}${ongoing && index === transcript.length - 1 ? ' new-turn' : ''}`} key={`${call.id}-${index}`}>
        <span className="turn-speaker">{role === 'agent' ? <Headphones size={14} /> : <Storefront size={14} />} {role === 'agent' ? 'CallSaathi' : 'Pharmacy'}</span>
        <LiveLine text={text} animate={expanded && ongoing && index >= initialCount.current && index === transcript.length - 1} />
      </div>)}
      </div>
    </div>}
    {call.summary && <div className="call-summary"><strong>Call summary</strong><p>{call.summary}</p></div>}
    </div>
  </div>
}

const priceFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })

function DemoCallbackPreview({ winner, language }) {
  const [voice, setVoice] = useState(null)
  const [playing, setPlaying] = useState(false)
  const [playError, setPlayError] = useState(false)
  const speech = window.speechSynthesis
  const utteranceRef = useRef(null)

  useEffect(() => {
    if (!speech || !window.SpeechSynthesisUtterance) return
    function selectVoice() {
      const match = (candidate) => candidate.localService && candidate.lang.toLowerCase().startsWith(language.split('-')[0])
      const voices = speech.getVoices().filter(match)
      setVoice(voices.find((candidate) => candidate.lang === language) || voices[0] || null)
    }
    selectVoice()
    speech.addEventListener('voiceschanged', selectVoice)
    return () => {
      speech.removeEventListener('voiceschanged', selectVoice)
      if (utteranceRef.current) {
        utteranceRef.current = null
        speech.cancel()
      }
    }
  }, [language, speech])

  function togglePlayback() {
    if (utteranceRef.current) {
      utteranceRef.current = null
      speech.cancel()
      setPlaying(false)
      return
    }

    const product = winner ? [winner.product_name, winner.strength, winner.form].filter(Boolean).join(' ') : ''
    const hindi = language === 'hi-IN'
    const script = winner
      ? hindi
        ? `नमस्ते, मैं CallSaathi हूँ। ${winner.name} ने पुष्टि की है कि ${product} की ${winner.quantity} इकाइयाँ ${winner.price} रुपये में उपलब्ध हैं। दवा ${winner.pickup_minutes} मिनट में ले सकते हैं।`
        : `Hello, this is CallSaathi. ${winner.name} confirmed ${winner.quantity} units of ${product} for ${winner.price} rupees. Pickup in ${winner.pickup_minutes} minutes.`
      : hindi
        ? 'नमस्ते, मैं CallSaathi हूँ। किसी भी फ़ार्मेसी ने आपकी माँगी हुई दवा उपलब्ध होने की पुष्टि नहीं की।'
        : 'Hello, this is CallSaathi. None of the pharmacies confirmed availability for your exact request.'

    const utterance = new SpeechSynthesisUtterance(script)
    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.onend = () => finish(false)
    utterance.onerror = () => finish(true)
    function finish(failed) {
      if (utteranceRef.current !== utterance) return
      utteranceRef.current = null
      setPlaying(false)
      setPlayError(failed)
    }
    utteranceRef.current = utterance
    setPlaying(true)
    setPlayError(false)
    speech.speak(utterance)
  }

  if (!voice) return null
  return <div className="callback-preview"><button className="text-button" type="button" onClick={togglePlayback}>{playing ? <Square size={15} weight="fill" /> : <Play size={15} weight="fill" />}{playing ? 'Stop demo callback' : 'Play demo callback'}</button>{playError && <span role="status">Local voice playback is unavailable.</span>}</div>
}

function Results({ job, language }) {
  const winner = job.winner
  const stockConfirmed = !winner && job.calls.some((call) => call.stock_result === 'confirmed')
  const unverified = !winner && job.calls.some((call) => call.stock_result === 'unverified')
  const pickup = winner?.pickup_minutes
  const exactPickup = pickup === 0 ? 'Ready now' : Number.isFinite(pickup) ? `${pickup} min to pickup` : ''
  const exactPrice = winner?.price != null && Number.isFinite(Number(winner.price)) ? priceFormat.format(Number(winner.price)) : winner?.price
  const matchingOffers = job.calls.filter((call) => call.offer?.exact_match && call.status === 'completed')
  const otherMatches = matchingOffers.filter((call) => call.id !== winner?.call_id)
  const callbackStatus = CALLBACK[job.call_status] || 'Status unavailable'
  const winningReason = otherMatches.length === 0
    ? 'This pharmacy confirmed the requested medicine and quantity.'
    : job.ranking === 'price'
      ? 'Lowest confirmed price, with earlier pickup breaking ties.'
      : 'Earliest confirmed pickup, with lower price breaking ties.'
  return <section className="results" aria-labelledby="results-heading">
    <div className="results-heading"><span className="section-icon">{winner || stockConfirmed ? <CheckCircle size={22} weight="bold" /> : <XCircle size={22} weight="bold" />}</span><h3 id="results-heading">{winner ? 'Best confirmed match' : stockConfirmed ? 'Stock confirmed · quote incomplete' : unverified ? 'Transcript review unavailable' : 'No confirmed match'}</h3></div>
    {winner ? <>
      <div className="result-main"><strong>{winner.name}</strong><span>{[winner.product_name, winner.strength, winner.form].filter(Boolean).join(' · ')}{winner.quantity != null ? ` · Qty ${winner.quantity}` : ''}</span></div>
      {(exactPrice || exactPickup) && <div className="result-details">{exactPrice && <span><Receipt size={17} /> {exactPrice}</span>}{exactPickup && <span><Clock size={17} /> {exactPickup}</span>}</div>}
      <p className="result-why">{winner.reason || winningReason}</p>
    </> : <p className="result-why">{stockConfirmed ? 'A pharmacy confirmed availability. Price or pickup details are missing.' : unverified ? 'Open the transcript or recording to check the pharmacy’s answer.' : job.stop_requested ? 'No complete quote was collected before the search stopped.' : 'The calls ended without a complete quote for the requested medicine and quantity.'}</p>}
    <div className="callback-status"><PhoneCall size={17} /><strong>Callback</strong><span>{callbackStatus}</span></div>
    {job.callback_recording_id && <CallRecording jobId={job.id} callId={job.callback_recording_id} label="Play callback recording" />}
    {language && job.mode === 'demo' && job.call_status === 'simulated' && <DemoCallbackPreview winner={winner} language={language} />}
  </section>
}

function ActiveCalls({ job }) {
  const [selectedId, setSelectedId] = useState(null)
  const [transcriptOpen, setTranscriptOpen] = useState(true)
  const selected = job.calls.find((call) => call.id === selectedId)
    || job.calls.find((call) => call.id === job.winner?.call_id)
    || job.calls.find((call) => call.transcript?.length)
    || job.calls[0]

  return <>
    <div className="call-list" role="group" aria-label="Pharmacy transcripts">
      {job.calls.map((call) => <button type="button" className="call-list-row" key={call.id} aria-pressed={call.id === selected?.id} aria-controls="active-transcript" onClick={() => { setSelectedId(call.id); setTranscriptOpen(true) }}>
        <span className="location-icon"><Storefront size={18} /></span>
        <span className="call-name"><strong>{call.name}</strong><small>{call.phone}</small></span>
        <span className={`call-status status-${call.status}`}><span className="state-dot" />{STATUS[call.status] || call.status}</span>
        <CaretRight size={16} className="call-chevron" />
      </button>)}
    </div>
    {selected?.has_recording && <CallRecording key={'recording-' + selected.id} jobId={job.id} callId={selected.id} label="Play call recording" />}
    <Transcript key={selected?.id} call={selected} ongoing={selected && !TERMINAL.has(selected.status)} expanded={transcriptOpen} onToggle={() => setTranscriptOpen((value) => !value)} />
  </>
}

export function CallMonitor({ job, language, connection, monitorRef, onStop, onClose, stopping, stopError }) {
  const completed = job.status === 'completed'
  const allCallsFinished = job.calls.length > 0 && job.calls.every((call) => TERMINAL.has(call.status))
  const status = job.stop_requested ? completed ? 'Stopped' : 'Stopping' : completed ? 'Complete' : connection === 'reconnecting' ? 'Reconnecting' : 'In progress'

  return <section className="monitor-panel panel" ref={monitorRef} tabIndex={-1} aria-labelledby="monitor-heading">
    <div className="panel-top monitor-top">
      <div className="panel-heading"><span className="section-icon"><Waveform size={22} weight="bold" /></span><h2 id="monitor-heading">{job.mode === 'demo' ? 'Demo calls' : 'Call activity'}</h2></div>
      <div className="monitor-actions">
        <span className={`monitor-status${!completed ? ' monitor-running' : ''}`} role="status"><span className="state-dot" />{status}</span>
        {!completed && !job.stop_requested && <button className="text-button" type="button" disabled={stopping} onClick={onStop}>{job.mode === 'demo' ? 'Hang up' : 'Stop search'}</button>}
        <button className="icon-button" type="button" aria-label="Hide call activity" onClick={onClose}><X size={18} /></button>
      </div>
    </div>

    {completed && <Results key={job.id} job={job} language={language} />}
    {!completed && connection === 'reconnecting' && <p className="stream-notice" role="status"><CircleNotch size={17} className="spin" /> Reconnecting to call updates…</p>}
    {stopError && <p className="stream-notice" role="alert">{stopError}</p>}
    {!completed && job.stop_requested && <p className="stream-notice" role="status">Queued calls were cancelled. Calls already placed can finish normally.</p>}
    {!completed && !job.stop_requested && allCallsFinished && <p className="stream-notice" role="status"><CircleNotch size={17} className="spin" /> {job.call_status === 'calling' ? 'Calling you with the results…' : 'Preparing call results…'}</p>}
    <ActiveCalls key={job.id} job={job} />
  </section>
}
