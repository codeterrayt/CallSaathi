import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  CaretDown, CheckCircle, CircleNotch, Clock, Headphones, Pause, PhoneCall, Play, Receipt, Storefront, Waveform, XCircle,
} from '@phosphor-icons/react'
import { api } from './api.js'

const TERMINAL = new Set(['completed', 'no_answer', 'failed', 'timed_out', 'cancelled'])
const STATUS = { queued: 'Queued', calling: 'Calling', ringing: 'Ringing', connected: 'Talking', completed: 'Complete', no_answer: 'No answer', failed: 'Failed', timed_out: 'Timed out', cancelled: 'Stopped' }
const CALLBACK = { pending: 'Pending', calling: 'Calling you', completed: 'Callback complete', failed: 'Callback failed', no_answer: 'No answer', simulated: 'Callback simulated', skipped: 'Skipped · offer incomplete', not_requested: 'Not requested', cancelled: 'Cancelled' }

function callStatus(call) {
  if (call.status === 'connected' && !call.transcript?.length) return 'Connected'
  return STATUS[call.status] || call.status
}

function RollingStatus({ text }) {
  const [labels, setLabels] = useState({ current: text, previous: null })
  useLayoutEffect(() => {
    setLabels((last) => last.current === text ? last : { current: text, previous: last.current })
  }, [text])

  return <>
    <span className="sr-only">{text}</span>
    <span className="status-reel" aria-hidden="true">
      <span key={`in-${labels.current}`} className={labels.previous ? 'status-reel-enter' : undefined}>{labels.current}</span>
      {labels.previous && <span key={`out-${labels.previous}`} className="status-reel-exit"
        onAnimationEnd={() => setLabels((last) => last === labels ? { ...last, previous: null } : last)}>{labels.previous}</span>}
    </span>
  </>
}

function useTranscriptReveal(transcript, animate) {
  const [cursor, setCursor] = useState({ index: transcript.length, words: 0 })
  // A provider may deliver several finished turns together. Catch up older ones
  // immediately and reveal the latest two in order.
  const index = Math.max(cursor.index, transcript.length - 2)
  const text = transcript[index]?.text
  const wordEnds = text ? Array.from(text.matchAll(/\S+/gu), (word) => word.index + word[0].length) : []
  const word = index === cursor.index ? cursor.words : 0
  useEffect(() => {
    if (!animate) {
      setCursor((current) => current.index === transcript.length && current.words === 0
        ? current : { index: transcript.length, words: 0 })
      return
    }
    if (text === undefined) return
    const delay = Math.max(32, Math.min(62, Math.round(850 / Math.max(wordEnds.length, 1))))
    const timer = setTimeout(() => setCursor(
      word + 1 >= wordEnds.length ? { index: index + 1, words: 0 } : { index, words: word + 1 },
    ), delay)
    return () => clearTimeout(timer)
  }, [animate, index, text, transcript.length, word, wordEnds.length])

  return {
    visible: animate ? transcript.slice(0, index + 1) : transcript,
    activeIndex: animate && text !== undefined ? index : -1,
    partial: text?.slice(0, wordEnds[word - 1] ?? 0) || '',
  }
}

function recordingTime(seconds) {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

function CallRecording({ jobId, callId, audioCommand, callback, onPlayback }) {
  const player = useRef(null)
  const attempt = useRef(null)
  const localAudio = useRef(null)
  const [status, setStatus] = useState('')
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [readiness, setReadiness] = useState('checking')
  const [readinessCheck, setReadinessCheck] = useState(0)
  const recordingUrl = `/api/jobs/${jobId}/calls/${callId}/recording`

  useEffect(() => {
    const controller = new AbortController()
    let timer
    let delay = 1500
    async function check() {
      try {
        const { status } = await api(`/jobs/${jobId}/calls/${callId}/recording/status`, {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]),
        })
        if (controller.signal.aborted) return
        setReadiness(status)
        if (status === 'ready' || status === 'unavailable') return
      } catch {
        if (controller.signal.aborted) return
        setReadiness('processing')
      }
      timer = setTimeout(check, delay)
      delay = Math.min(delay * 2, 12_000)
    }
    check()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [jobId, callId, readinessCheck])

  async function play() {
    const audio = player.current
    if (readiness !== 'ready' || !audio || attempt.current) return
    const controller = new AbortController()
    attempt.current = controller
    onPlayback?.(audio)
    if (audio.error) audio.load()
    setStatus('')
    try {
      try {
        await audio.play()
        return
      } catch (error) {
        if (error.name === 'AbortError' || error.name === 'NotAllowedError' || localAudio.current) throw error
      }
      setStatus('Loading recording…')
      const response = await fetch(recordingUrl, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]),
      })
      if (!response.ok) throw Object.assign(new Error('Recording request failed'), { status: response.status })
      const blob = await response.blob()
      if (controller.signal.aborted || player.current !== audio) return
      localAudio.current = URL.createObjectURL(blob)
      audio.src = localAudio.current
      setStatus('')
      await audio.play()
    } catch (error) {
      if (controller.signal.aborted || error.name === 'AbortError') return
      if (error.name === 'NotAllowedError') setStatus('Press play to start the recording.')
      else if (error.status === 404) {
        setStatus('')
        setReadiness('processing')
        setReadinessCheck((current) => current + 1)
      }
      else if (localAudio.current) setStatus('Your browser couldn’t decode this recording.')
      else setStatus('The recording couldn’t be loaded. Press play to retry.')
    } finally {
      if (attempt.current === controller) attempt.current = null
    }
  }

  useEffect(() => {
    if (!audioCommand) return
    if (audioCommand.play) play()
    else {
      attempt.current?.abort()
      player.current?.pause()
    }
  }, [audioCommand, readiness])
  useEffect(() => {
    const audio = player.current
    return () => {
      attempt.current?.abort()
      audio?.pause()
      if (localAudio.current) URL.revokeObjectURL(localAudio.current)
    }
  }, [])
  const label = callback ? 'Callback recording' : 'Call recording'
  return <div className="call-recording" role="group" aria-label={label}>
    <audio ref={player} preload="none" src={readiness === 'ready' ? recordingUrl : undefined}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
      onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
      onError={() => {
        setPlaying(false)
        if (!attempt.current) setStatus('Press play to retry the recording.')
      }} />
    <button className="recording-play" type="button" aria-label={playing ? 'Pause recording' : 'Play recording'}
      disabled={readiness !== 'ready'}
      onClick={() => { if (playing) player.current?.pause(); else play() }}>
      {readiness === 'checking' || readiness === 'processing' ? <CircleNotch size={18} className="spin" />
        : playing ? <Pause size={18} weight="fill" /> : <Play size={18} weight="fill" />}
    </button>
    <div className="recording-body">
      <div className="recording-caption"><strong>{label}</strong><span>{recordingTime(position)}{duration > 0 ? ` / ${recordingTime(duration)}` : ''}</span></div>
      <input type="range" aria-label="Recording position" min="0" max={duration || 1} step="0.1"
        value={Math.min(position, duration || 1)} disabled={duration <= 0}
        aria-valuetext={`${recordingTime(position)} of ${recordingTime(duration)}`}
        onChange={(event) => {
          const seconds = Number(event.target.value)
          player.current.currentTime = seconds
          setPosition(seconds)
        }} />
      <small role="status">{status || (readiness === 'ready' ? 'Ready to listen' : readiness === 'unavailable' ? 'Recording unavailable' : 'Preparing recording…')}</small>
    </div>
  </div>
}

function Transcript({ jobId, call, ongoing, general, replaying }) {
  const original = call?.transcript || []
  const [useEnglish, setUseEnglish] = useState(false)
  const [english, setEnglish] = useState(null)
  const [translationError, setTranslationError] = useState('')
  const [retry, setRetry] = useState(0)
  const update = call?.transcript_updated_at
  const translate = useEnglish && !replaying
  const transcript = translate ? english || [] : original
  const transcriptRef = useRef(null)
  const turnsRef = useRef(null)
  const followsLatest = useRef(true)
  const animate = ongoing && !replaying && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const { visible, activeIndex, partial } = useTranscriptReveal(transcript, animate)
  const lastUpdate = call?.transcript_updated_at
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!translate || !original.length) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setTranslationError('')
      api(`/jobs/${jobId}/calls/${call.id}/transcript/english`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(28_000)]),
      }).then(({ turns }) => {
        if (!controller.signal.aborted) setEnglish(turns)
      }).catch((error) => {
        if (!controller.signal.aborted) setTranslationError(error.message)
      })
    }, ongoing ? 650 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [translate, original.length, update, jobId, call?.id, retry, ongoing])

  useEffect(() => {
    if (!ongoing || !lastUpdate) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [ongoing, lastUpdate])

  useEffect(() => {
    const view = transcriptRef.current
    const turns = turnsRef.current
    if (!view || !turns) return
    function follow() {
      if (followsLatest.current) view.scrollTop = view.scrollHeight
    }
    follow()
    const resize = new ResizeObserver(follow)
    resize.observe(turns)
    return () => resize.disconnect()
  }, [transcript.length === 0])

  if (!call) return null

  return <div className="transcript-area">
    <div className="transcript-toggle">
      <span><Headphones size={17} /> {ongoing ? 'Live transcript' : 'Transcript'}</span>
      <div className="transcript-tools">
        <span>{original.length} turns</span>
        {!replaying && original.length > 0 && <div className="transcript-languages" role="group" aria-label="Transcript language">
          <button type="button" aria-pressed={!useEnglish} onClick={() => setUseEnglish(false)}>Original</button>
          <button type="button" aria-pressed={useEnglish} onClick={() => setUseEnglish(true)}>English</button>
        </div>}
      </div>
    </div>
    {!original.length && <p className="no-transcript">{ongoing ? 'Waiting for the first transcript line.' : 'No conversation transcript is available for this call.'}</p>}
    {translate && original.length > 0 && !english && !translationError && <p className="no-transcript" role="status">Translating transcript…</p>}
    {translate && translationError && <p className="no-transcript" role="status">{translationError}{' '}
      <button className="sample-button" onClick={() => setRetry((current) => current + 1)}>Retry</button></p>}
    {ongoing && lastUpdate && <p className="no-transcript">
      Last update {Math.max(0, Math.floor((now - Date.parse(lastUpdate)) / 1000))}s ago
    </p>}
    {transcript.length > 0 && <div className="transcript-log" ref={transcriptRef} role="log" aria-label={`Transcript for ${call.name}`} tabIndex={0} onScroll={(event) => {
      const log = event.currentTarget
      followsLatest.current = log.scrollHeight - log.scrollTop - log.clientHeight <= 24
    }}>
      <div ref={turnsRef} className="transcript-turns">
      {visible.map(({ role, text }, index) => <div className={`transcript-turn ${role === 'agent' ? 'turn-agent' : 'turn-pharmacy'}${index === activeIndex ? ' new-turn' : ''}`} key={`${call.id}-${index}`}>
        <span className="turn-speaker">{role === 'agent' ? <Headphones size={14} /> : <Storefront size={14} />} {role === 'agent' ? 'CallSaathi' : general ? 'Business' : 'Pharmacy'}</span>
        <p><span className="sr-only">{text}</span><span className="transcript-text" aria-hidden="true">{index === activeIndex ? partial : text}</span></p>
      </div>)}
      </div>
    </div>}
  </div>
}

const priceFormat = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })

function Results({ job, audioCommand, onPlayback }) {
  const winner = job.winner
  const general = job.kind === 'general'
  const stockConfirmed = !general && !winner && job.calls.some((call) => call.stock_result === 'confirmed')
  const unverified = !general && !winner && job.calls.some((call) => call.stock_result === 'unverified')
  const pickup = winner?.pickup_minutes
  const exactPickup = general ? '' : pickup === 0 ? 'Ready now' : Number.isFinite(pickup) ? `${pickup} min to pickup` : ''
  const exactPrice = winner?.price != null && Number.isFinite(Number(winner.price)) ? priceFormat.format(Number(winner.price)) : winner?.price
  const matchingOffers = job.calls.filter((call) => call.offer?.exact_match && call.status === 'completed')
  const otherMatches = matchingOffers.filter((call) => call.id !== winner?.call_id)
  const callbackStatus = CALLBACK[job.call_status] || 'Status unavailable'
  const hasUnscopedPrice = general && job.calls.some((call) => call.vendor_quote?.total_rupees != null)
  const winningReason = otherMatches.length === 0
    ? 'This pharmacy confirmed the requested medicine and quantity.'
    : job.ranking === 'price'
      ? 'Lowest confirmed price, with earlier pickup breaking ties.'
      : 'Earliest confirmed pickup, with lower price breaking ties.'
  return <section className="results" aria-label="Search results">
    <div className="results-heading"><span className="section-icon">{winner || stockConfirmed ? <CheckCircle size={22} weight="bold" /> : <XCircle size={22} weight="bold" />}</span><h3>{general ? (winner ? 'Best vendor quote' : 'No confirmed quote') : winner ? 'Best confirmed match' : stockConfirmed ? 'Stock confirmed · quote incomplete' : unverified ? 'Transcript review unavailable' : 'No confirmed match'}</h3></div>
    {winner ? <>
      <div className="result-main"><strong>{winner.name}</strong><span>{general ? winner.product_name : [winner.product_name, winner.strength, winner.form].filter(Boolean).join(' · ')}{!general && winner.quantity != null ? ` · Qty ${winner.quantity}` : ''}</span></div>
      {(exactPrice || exactPickup) && <div className="result-details">{exactPrice && <span><Receipt size={17} /> {exactPrice}</span>}{exactPickup && <span><Clock size={17} /> {exactPickup}</span>}</div>}
      <p className="result-why">{general ? job.calls.find((call) => call.id === winner.call_id)?.summary : winner.reason || winningReason}</p>
    </> : general ? hasUnscopedPrice && <p className="result-why">Select a call to see what the vendor quoted and what it covers.</p>
      : <p className="result-why">{stockConfirmed ? 'A pharmacy confirmed availability. Price or pickup details are missing.' : unverified ? 'Open the transcript or recording to check the pharmacy’s answer.' : job.stop_requested ? 'No complete quote was collected before the search stopped.' : 'The calls ended without a complete quote for the requested medicine and quantity.'}</p>}
    {!general && job.call_status !== 'not_requested' && <div className="callback-status"><PhoneCall size={17} /><strong>Callback</strong><span>{callbackStatus}</span></div>}
    {job.callback_recording_id && <CallRecording jobId={job.id} callId={job.callback_recording_id} audioCommand={audioCommand?.callback ? audioCommand : null} onPlayback={onPlayback} callback />}
  </section>
}

export function hasTranscriptCard(call) {
  return call.status !== 'timed_out' && !call.transcript_hidden &&
    (call.status !== 'no_answer' || Boolean(call.transcript?.length))
}

export function contactNumberLabel(call, job) {
  return job?.mode === 'demo' ? '+91 XXXXX XXXXX' : call.phone
}

export function monitoredCall(job, selectedCallId) {
  if (!job) return undefined
  const explicit = job.calls.find((call) => call.id === selectedCallId)
  if (explicit) return hasTranscriptCard(explicit) ? explicit : undefined
  const calls = job.calls.filter(hasTranscriptCard)
  return calls.find((call) => call.status === 'connected')
    || calls.find((call) => call.status === 'calling')
    || calls.find((call) => call.id === job.winner?.call_id)
    || calls.find((call) => call.transcript?.length)
    || calls[0]
}

function CallTranscriptCard({ call, job, expanded, onToggle, audioCommand, onPlayback, transcriptId, replaying }) {
  const transcript = call.transcript || []
  const ongoing = !TERMINAL.has(call.status)
  const general = job.kind === 'general'
  const recordingCommand = !audioCommand?.callback && audioCommand?.callId === call.id ? audioCommand : null
  return <section className="call-transcript-card panel" id={transcriptId} data-status={call.status} aria-label={`Call with ${call.name}`}>
    <button type="button" className="transcript-card-toggle" aria-expanded={expanded}
      aria-controls={`${transcriptId}-content`} onClick={onToggle}>
      <span className="transcript-card-icon"><Headphones size={17} /></span>
      <span><strong>{call.name}</strong><small>{transcript.length ? `${transcript.length} ${transcript.length === 1 ? 'turn' : 'turns'}` : callStatus(call)}</small></span>
      <CaretDown size={15} className="transcript-card-caret" />
    </button>
    <div id={`${transcriptId}-content`} hidden={!expanded}>
      {expanded && <>
        {(call.summary || general && call.vendor_quote) && <div className="call-summary"><strong>Call summary</strong><p>{call.summary}</p>
          {general && call.vendor_quote && <small>{call.vendor_quote.total_rupees == null
            ? 'No vendor price stated'
            : `Vendor stated ${priceFormat.format(call.vendor_quote.total_rupees)}${call.vendor_quote.price_scope === 'partial' ? ' · partial quote' : call.vendor_quote.price_scope === 'unclear' ? ' · scope unconfirmed' : ''}`}</small>}
        </div>}
        {call.has_recording && <CallRecording jobId={job.id} callId={call.id} audioCommand={recordingCommand} onPlayback={onPlayback} />}
        <Transcript jobId={job.id} call={call} ongoing={ongoing} general={general} replaying={replaying} />
      </>}
    </div>
  </section>
}

export function CallTranscripts({ job, selectedCallId, expanded, onSelectCall, onCollapse, audioCommand, onPlayback, transcriptId, replaying }) {
  const selected = expanded ? monitoredCall(job, selectedCallId) : null
  return job.calls.filter(hasTranscriptCard).map((call) => <CallTranscriptCard key={call.id} job={job} call={call}
    transcriptId={`${transcriptId}-${call.id}`} expanded={call.id === selected?.id}
    onToggle={call.id === selected?.id ? onCollapse : () => onSelectCall(call.id)}
    audioCommand={audioCommand} onPlayback={onPlayback} replaying={replaying} />)
}

function ActiveCalls({ job, selectedCallId, onSelectCall, transcriptOpen, transcriptId }) {
  const selected = transcriptOpen ? monitoredCall(job, selectedCallId) : null
  return <ul className="call-list" aria-label="Calls">
    {job.calls.map((call) => <li key={call.id}>
      <button className="call-list-row" type="button" aria-pressed={call.id === selected?.id}
        disabled={!hasTranscriptCard(call)} aria-controls={hasTranscriptCard(call) ? `${transcriptId}-${call.id}` : undefined}
        onClick={() => onSelectCall(call.id)}>
        <span className="location-icon"><Storefront size={18} /></span>
        <span className="call-name"><strong>{call.name}</strong><small>{contactNumberLabel(call, job)}</small></span>
        <span className={`call-status status-${call.status}`}>
          {['calling', 'ringing'].includes(call.status) ? <PhoneCall size={13} aria-hidden="true" />
            : call.status === 'connected' && call.transcript?.length > 0 ? <Waveform size={13} aria-hidden="true" />
              : <span className="state-dot" aria-hidden="true" />}
          <RollingStatus text={callStatus(call)} />
        </span>
      </button>
    </li>)}
  </ul>
}

export function CallMonitor({ job, connection, selectedCallId, onSelectCall, transcriptOpen, audioCommand, onPlayback, transcriptId }) {
  const headingId = React.useId()
  const completed = job.status === 'completed'
  const allCallsFinished = job.calls.length > 0 && job.calls.every((call) => TERMINAL.has(call.status))
  const status = job.stop_requested ? completed ? 'Stopped' : 'Stopping' : completed ? 'Complete' : connection === 'reconnecting' ? 'Reconnecting' : 'In progress'
  const activeCount = job.calls.filter((call) => ['calling', 'ringing', 'connected'].includes(call.status)).length

  return <section className="monitor-panel panel" aria-labelledby={headingId}>
    <div className="panel-top monitor-top">
      <div className="panel-heading"><span className="section-icon"><Waveform size={22} weight="bold" /></span><h2 id={headingId}>{job.replay ? 'Saved call replay' : job.mode === 'demo' ? 'Demo calls' : 'Call activity'}</h2></div>
      <div className="monitor-actions">
        <span className={`monitor-status${!completed ? ' monitor-running' : ''}`} role="status"><span className="state-dot" aria-hidden="true" /><RollingStatus text={status} /></span>
      </div>
    </div>

    {activeCount > 0 && <p className="parallel-status" role="status">{activeCount} {activeCount === 1 ? 'call' : 'calls'} in progress</p>}

    {!completed && connection === 'reconnecting' && <p className="stream-notice" role="status"><CircleNotch size={17} className="spin" /> Reconnecting to call updates…</p>}
    {!completed && job.stop_requested && <p className="stream-notice" role="status">Queued calls were cancelled. Calls already placed can finish normally.</p>}
    {!completed && !job.stop_requested && allCallsFinished && <p className="stream-notice" role="status"><CircleNotch size={17} className="spin" /> {job.call_status === 'calling' ? 'Calling you with the results…' : 'Preparing call results…'}</p>}
    <ActiveCalls key={'calls-' + job.id} job={job} selectedCallId={selectedCallId} onSelectCall={onSelectCall}
      transcriptOpen={transcriptOpen} transcriptId={transcriptId} />
    {completed && <Results key={'results-' + job.id} job={job} audioCommand={audioCommand} onPlayback={onPlayback} />}
  </section>
}
