import React, { useEffect, useId, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowCounterClockwise, CircleNotch, ClockCounterClockwise, MagnifyingGlass, Microphone, Plus, ShieldCheck, Stop, Storefront } from '@phosphor-icons/react'
import '@fontsource-variable/manrope'
import '@fontsource-variable/space-grotesk'
import { api, assistantTurn, businessLookup, useJobStream } from './api.js'
import { CallMonitor, CallTranscripts, contactNumberLabel, hasTranscriptCard, monitoredCall } from './monitor.jsx'
import { archiveConversation, History, rememberJob, savedConversation } from './history.jsx'
import { KeySetup } from './key-setup.jsx'
import { ModeHero } from './mode-hero.jsx'
import { replaySearch } from './replay.js'
import './styles.css'

const JOB_KEY = 'callsaathi.lastJobId'
const LANGUAGE_KEY = 'callsaathi.replyLanguage'
const SESSION_KEY = 'callsaathi.session.v1'
const SAVED_CHAT_LIMIT = 200
const EMPTY = { name: '', strength: '', form: '', quantity: null, locality: '', callback_phone: '', callback_requested: null, pharmacy_phones: [], ranking: 'pickup', language: 'en-IN', brief: '', service: '', category: '', budget: '', timing: '', calendar_date: null, requirements: '', business_numbers: [] }
const REQUIRED_FIELDS = {
  pharmacy: ['name', 'strength', 'form', 'quantity', 'locality'],
  general: ['service', 'locality', 'budget', 'timing'],
}
const GENERAL_SAMPLE = {
  kind: 'general', brief: 'Sample birthday decoration quote.', name: 'Birthday balloon decoration',
  strength: 'Service', form: 'Quote', quantity: 1, locality: 'Pune', budget: '₹10,000', timing: 'this Saturday',
  requirements: 'Birthday setup for 20 guests', ranking: 'price', mode: 'demo',
  contacts: [
    { name: 'Party Studio', phone: '+12025550101' },
    { name: 'Balloon House', phone: '+12025550102' },
    { name: 'Celebration Co.', phone: '+12025550103' },
  ],
}

function sampleConversation(kind, count) {
  const request = kind === 'general'
    ? ['I need birthday balloon decorations in Pune.', 'What’s your budget and when do you need the setup?', 'Up to ₹10,000 for 20 guests this Saturday.']
    : ['Can you find Dolo 650 mg tablets in Mumbai?', 'How many tablets do you need?', 'Five, please.']
  return [
    { role: 'user', text: request[0] },
    { role: 'assistant', text: request[1] },
    { role: 'user', text: request[2] },
    { role: 'assistant', text: `I found ${count} numbers. Shall I check them?` },
    { role: 'user', text: 'Yes, go ahead.' },
    { role: 'assistant', text: 'I’ll check now.', phase: 'calls' },
  ]
}

function SearchProgress({ lookup, language }) {
  const checking = lookup.phase === 'verifying'
  const hindi = language === 'hi-IN'
  const title = checking
    ? hindi ? 'प्रकाशित नंबर जाँच रहे हैं' : 'Checking published numbers'
    : hindi ? 'फ़ोन नंबर खोज रहे हैं' : 'Searching for phone numbers'
  return <div className="lookup-progress" role="status" data-phase={lookup.phase}>
    <span className="lookup-icon" aria-hidden="true">
      {checking ? <ShieldCheck size={20} weight="bold" /> : <MagnifyingGlass size={20} weight="bold" />}
    </span>
    <span className="lookup-details">
      <strong key={lookup.phase}>{title}</strong>
      <span dir="auto">{[lookup.subject, lookup.locality].filter(Boolean).join(' · ')}</span>
    </span>
    <span className="lookup-track" aria-hidden="true" />
  </div>
}

function VoiceBox({ busy, disabled, searching, draft, setDraft, onSend, inputRef, kind }) {
  const [edited, setEdited] = useState(false)
  const [composing, setComposing] = useState(false)
  const sendRef = useRef(onSend)
  sendRef.current = onSend

  useEffect(() => {
    const text = draft.trim()
    if (!text || !edited || busy || disabled || composing) return
    // Flow inserts a completed dictation into the focused field. The short delay lets the user correct it before dispatch.
    const timer = setTimeout(() => {
      setDraft('')
      setEdited(false)
      sendRef.current(text)
    }, 800)
    return () => clearTimeout(timer)
  }, [draft, edited, busy, disabled, composing, setDraft])

  return <div className={`dictation-box${disabled ? ' dictation-unavailable' : ''}`}>
    <Microphone size={21} weight="bold" aria-hidden="true" />
    <textarea ref={inputRef} aria-label="Dictate your request" aria-describedby="wispr-note" autoFocus rows={2} disabled={disabled}
      maxLength={1500} placeholder={disabled ? 'Live requests unavailable' : kind === 'general' ? 'What are you looking for?' : 'What medicine do you need?'} value={draft}
      onChange={(event) => { setEdited(true); setDraft(event.target.value) }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || edited || busy || !draft.trim()) return
        event.preventDefault()
        setDraft('')
        sendRef.current(draft.trim())
      }}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} />
    {busy && !searching && <CircleNotch size={19} className="spin" aria-label="Working" />}
  </div>
}

function Conversation({ turns, streamedReply, containerRef, label = 'Conversation' }) {
  if (!turns.length) return null
  return <section ref={containerRef} className="intake-history" aria-label={label} aria-live={containerRef ? 'polite' : undefined}>
    {turns.some((turn) => turn.reconstructed) && <small className="reconstructed-message">Includes reconstructed replies</small>}
    {turns.map(({ role, text }, index) => <p className={'intake-message intake-' + role} key={index}>{text}</p>)}
    {streamedReply && <p className="intake-message intake-assistant" aria-hidden="true" data-streaming="true">{streamedReply}</p>}
  </section>
}

function App() {
  const [saved] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)) } catch { return null }
  })
  const [details, setDetails] = useState(() => {
    if (saved?.details) return { ...EMPTY, ...saved.details }
    try {
      if (localStorage.getItem(LANGUAGE_KEY) === 'hi-IN') return { ...EMPTY, language: 'hi-IN' }
    } catch {}
    return EMPTY
  })
  const [kind, setKind] = useState(saved?.kind || 'pharmacy')
  const [changedMode, setChangedMode] = useState(false)
  const [answering, setAnswering] = useState(saved?.answering || '')
  const [turns, setTurns] = useState(saved?.turns || [])
  const [draft, setDraft] = useState(saved?.draft || '')
  const [streamedReply, setStreamedReply] = useState('')
  const [plan, setPlan] = useState(saved?.plan || null)
  const [lookup, setLookup] = useState(null)
  const [job, setJob] = useState(null)
  const [live, setLive] = useState(null)
  const [generalLive, setGeneralLive] = useState(false)
  const [intakeReady, setIntakeReady] = useState(false)
  const [speechReady, setSpeechReady] = useState(false)
  const [busy, setBusy] = useState(true)
  const [panelOpen, setPanelOpen] = useState(saved?.panelOpen ?? true)
  const [transcriptOpen, setTranscriptOpen] = useState(saved?.transcriptOpen ?? false)
  const [selectedCallId, setSelectedCallId] = useState(saved?.selectedCallId || null)
  const [restored, setRestored] = useState(false)
  const [audioCommand, setAudioCommand] = useState(null)
  const [liveError, setLiveError] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [archiveRequest, setArchiveRequest] = useState(() => {
    const id = new URLSearchParams(window.location.search).get('history')
    return id ? { id } : null
  })
  const [archiveJob, setArchiveJob] = useState(null)
  const [archivedTurns, setArchivedTurns] = useState([])
  const [archiveCallId, setArchiveCallId] = useState(null)
  const [archiveTranscriptOpen, setArchiveTranscriptOpen] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [archiveDraft, setArchiveDraft] = useState('')
  const [replay, setReplay] = useState(null)
  const [replayLoading, setReplayLoading] = useState(false)
  const [replayMode, setReplayMode] = useState(null)
  const [shortcutLoading, setShortcutLoading] = useState(false)
  const [shortcutError, setShortcutError] = useState('')
  const [shortcutTurns, setShortcutTurns] = useState([])
  const [shortcutSource, setShortcutSource] = useState(null)
  const [shortcutOffer, setShortcutOffer] = useState(false)
  const shortcutLanguage = useRef(null)
  const shortcutRequest = useRef(null)
  const replayRequest = useRef(null)
  const stopReplayTimer = useRef(null)
  const resumedMessage = useRef('')
  const liveTranscriptId = useId()
  const archiveTranscriptId = useId()
  const inputRef = useRef(null)
  const chatRef = useRef(null)
  const turnsRef = useRef(turns)
  const lastAnnounced = useRef(null)
  const inFlight = useRef(false)
  const voicePlayer = useRef(null)
  const speechRevision = useRef(0)
  const replyLanguage = useRef(saved?.replyLanguage || null)
  const announcementRevision = useRef(0)
  const offered = useRef(Boolean(saved?.offered))
  const queuedRetry = useRef(saved?.queuedRetry || null)
  const alternativeSource = useRef(saved?.alternativeSource || null)
  const connection = useJobStream(job?.id, job?.status === 'completed', setJob)
  const archiveConnection = useJobStream(archiveJob?.id, archiveJob?.status === 'completed', setArchiveJob)
  const language = details.language
  const archiveId = archiveRequest?.id
  const archiveLabel = archivedTurns.length ? 'Saved conversation' : 'Saved request'
  const archivedChat = archiveConversation(archiveJob, archivedTurns)
  const shownTurns = replayMode ? shortcutTurns : archiveJob ? replay?.turns || archivedChat : turns
  const displayedArchive = replay?.job || archiveJob
  const displayedContacts = replayMode ? (shortcutOffer || archiveJob ? shortcutSource?.calls || [] : [])
    : archiveJob
    ? (!replay || replay.job.calls.some((call) => call.status !== 'queued') ? archiveJob.calls : [])
    : plan?.contacts || job?.calls || []
  const canReplay = (archiveJob || job)?.status === 'completed'
  const showPanel = Boolean(archiveJob || !replayMode && job && panelOpen)
  const showTranscripts = showPanel && Boolean((displayedArchive || job)?.calls.some(hasTranscriptCard))
  const displayedKind = replayMode || archiveJob?.kind || kind
  const intakeKeyMissing = live !== null && !intakeReady

  useEffect(() => () => {
    shortcutRequest.current?.abort()
    replayRequest.current?.abort()
    stopReplayTimer.current?.()
  }, [])

  useEffect(() => {
    if (!job || busy) return
    rememberJob(job, turns)
    if (turns.length) void syncConversation(job.id, turns)
  }, [job?.id, job?.status, turns, busy])

  function syncConversation(id, conversation) {
    return api('/jobs/' + encodeURIComponent(id) + '/conversation', {
      method: 'PUT', body: JSON.stringify(conversation.slice(0, SAVED_CHAT_LIMIT)),
    }).catch(() => {
      // History retains the browser copy if the backend is temporarily unreachable.
    })
  }

  useEffect(() => {
    if (!archiveRequest) return
    const controller = new AbortController()
    api('/jobs/' + encodeURIComponent(archiveRequest.id), {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]), cache: 'no-store',
    })
      .then((snapshot) => {
        if (controller.signal.aborted) return
        const conversation = savedConversation(snapshot, saved?.jobId === snapshot.id ? saved.turns : null)
        rememberJob(snapshot, conversation)
        if (conversation.length > (snapshot.conversation?.length || 0)) void syncConversation(snapshot.id, conversation)
        setArchivedTurns(conversation)
        setArchiveDraft('')
        setArchiveCallId(null)
        setArchiveTranscriptOpen(false)
        setArchiveJob(snapshot)
      })
      .catch((error) => { if (!controller.signal.aborted) setArchiveError(error.message) })
    return () => controller.abort()
  }, [archiveRequest])

  useEffect(() => {
    const chat = chatRef.current
    if (chat) chat.scrollTop = chat.scrollHeight
  }, [archiveJob?.id, shownTurns.length, streamedReply])

  useEffect(() => {
    if (archiveJob || !resumedMessage.current) return
    const utterance = resumedMessage.current
    resumedMessage.current = ''
    void accept(utterance)
  }, [archiveJob])

  useEffect(() => {
    let active = true
    async function restore() {
      try {
        const config = await api('/config')
        if (!active) return
        setLive(config.live_available)
        setGeneralLive(config.general_live_available)
        setIntakeReady(config.intake_available)
        setSpeechReady(config.speech_available)
        const previous = saved ? saved.jobId : localStorage.getItem(JOB_KEY)
        if (previous) {
          const snapshot = await api('/jobs/' + encodeURIComponent(previous))
          if (active) {
            setJob(snapshot)
            replaceTurns(savedConversation(snapshot, saved?.jobId === previous ? saved.turns : null))
            setKind(snapshot.kind || 'pharmacy')
            lastAnnounced.current = snapshot.status === 'completed' && queuedRetry.current !== snapshot.id ? snapshot.id : null
          }
        }
      } catch (error) {
        if (active && error.status !== 404) setLiveError(error.message)
      } finally {
        if (active) {
          setRestored(true)
          setBusy(false)
        }
      }
    }
    restore()
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!restored) return
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        details, kind, answering, turns, draft, plan, jobId: job?.id || null,
        panelOpen, transcriptOpen, selectedCallId, replyLanguage: replyLanguage.current,
        offered: offered.current, queuedRetry: queuedRetry.current, alternativeSource: alternativeSource.current,
      }))
    } catch {}
  }, [restored, details, kind, answering, turns, draft, plan, job?.id, panelOpen, transcriptOpen, selectedCallId, busy])

  useEffect(() => {
    if (archiveJob || job?.status !== 'completed' || busy || lastAnnounced.current === job.id) return
    if (job.mode !== 'demo' && !intakeReady) return
    lastAnnounced.current = job.id
    if (queuedRetry.current === job.id) {
      queuedRetry.current = null
      void finishQueuedRetry(job)
    } else if (!job.stop_requested && job.mode === 'demo') {
      const offer = job.winner
      const price = offer && new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(offer.price)
      const result = !offer ? 'The calls ended without a complete quote.'
        : job.kind === 'general' ? `${offer.name} offered the best quote at ${price}.`
          : `${offer.name} confirmed ${offer.quantity} tablets for ${price}, ready in ${offer.pickup_minutes} minutes.`
      say(result, 'en-IN', 'results')
    } else if (!job.stop_requested) {
      void announce('results', {}, job.kind, job.id)
    }
  }, [job, busy, intakeReady, archiveJob])

  async function announce(event, facts = {}, mode = kind, jobId = null) {
    if (!intakeReady) return false
    const revision = announcementRevision.current
    const spokenLanguage = replyLanguage.current || language
    try {
      const { reply } = await api('/assistant/notice', {
        method: 'POST',
        body: JSON.stringify({ event, facts, mode, language: spokenLanguage, job_id: jobId }),
      })
      if (revision !== announcementRevision.current || !reply.trim()) return false
      const phase = event === 'results' ? 'results' : ['calls_started', 'sample_loaded'].includes(event) ? 'calls' : null
      say(reply, spokenLanguage, phase)
      return true
    } catch (error) {
      if (revision === announcementRevision.current) setLiveError(error.message)
      return false
    }
  }

  function say(text, lang = replyLanguage.current || language, phase = null) {
    if (!text?.trim()) return
    replaceTurns([...turnsRef.current, { role: 'assistant', text, ...(phase && { phase }) }])
    speak(text, lang)
  }

  function speak(text, lang) {
    const speech = window.speechSynthesis
    voicePlayer.current?.pause()
    speech?.cancel()
    const revision = ++speechRevision.current
    const browserLanguage = lang === 'hinglish' ? 'hi-IN' : lang
    function browserVoice() {
      if (revision !== speechRevision.current || !speech || !window.SpeechSynthesisUtterance) return
      const voice = speech.getVoices().find((item) => item.lang.toLowerCase().startsWith(browserLanguage.slice(0, 2)))
      const response = new SpeechSynthesisUtterance(text)
      response.lang = browserLanguage
      if (voice) response.voice = voice
      speech.speak(response)
    }
    if (!speechReady) {
      browserVoice()
      return
    }
    api('/speech', { method: 'POST', body: JSON.stringify({ text: text.slice(0, 650), language: lang }) }).then(async ({ audio, media_type }) => {
      if (revision !== speechRevision.current) return
      const player = new Audio(`data:${media_type};base64,${audio}`)
      voicePlayer.current = player
      await player.play()
    }).catch(browserVoice)
  }

  function replaceTurns(next) {
    turnsRef.current = next
    setTurns(next)
  }

  function reset() {
    replyLanguage.current = null
    offered.current = false
    queuedRetry.current = null
    alternativeSource.current = null
    announcementRevision.current += 1
    speechRevision.current += 1
    voicePlayer.current?.pause()
    setDetails({ ...EMPTY, language })
    setAnswering('')
    replaceTurns([])
    setDraft('')
    setJob(null)
    setPlan(null)
    setSelectedCallId(null)
    setPanelOpen(true)
    setTranscriptOpen(false)
    setAudioCommand(null)
    try { localStorage.removeItem(JOB_KEY) } catch {}
  }

  function startRecordingPlayback(player) {
    speechRevision.current += 1
    voicePlayer.current?.pause()
    window.speechSynthesis?.cancel()
    document.querySelectorAll('.call-recording audio').forEach((audio) => {
      if (audio !== player) audio.pause()
    })
  }

  function selectKind(nextKind) {
    if (nextKind === kind || job?.status === 'running') return
    reset()
    setKind(nextKind)
    setChangedMode(true)
    inputRef.current?.focus({ preventScroll: true })
  }

  function selectLanguage(value) {
    replyLanguage.current = value
    setDetails((current) => ({ ...current, language: value }))
    setPlan((current) => current ? { ...current, language: value } : null)
    try { localStorage.setItem(LANGUAGE_KEY, value) } catch {}
    inputRef.current?.focus({ preventScroll: true })
  }

  async function start(payload) {
    const conversation = turnsRef.current.slice(0, SAVED_CHAT_LIMIT)
    const snapshot = await api('/jobs', { method: 'POST', body: JSON.stringify({ ...payload, conversation }) })
    showJob(snapshot)
    if (payload.mode === 'live') {
      await announce('calls_started', { count: payload.contacts.length, subject: payload.name }, payload.kind)
    }
  }

  function showJob(snapshot) {
    offered.current = false
    queuedRetry.current = null
    alternativeSource.current = null
    setPlan(null)
    setJob(snapshot)
    setPanelOpen(true)
    setTranscriptOpen(false)
    setSelectedCallId(null)
    setAudioCommand(null)
    try { localStorage.setItem(JOB_KEY, snapshot.id) } catch {}
  }

  function selectCall(callId) {
    setSelectedCallId(callId)
    setAudioCommand(null)
    setPanelOpen(true)
    setTranscriptOpen(true)
    revealTranscript(liveTranscriptId, callId)
  }

  function revealTranscript(id, callId) {
    requestAnimationFrame(() => {
      const heading = document.getElementById(`${id}-${callId}`)?.querySelector('.transcript-card-toggle')
      heading?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  function selectArchivedCall(id) {
    setArchiveCallId(id)
    setArchiveTranscriptOpen(true)
    revealTranscript(archiveTranscriptId, id)
  }

  function openSavedSearch(id) {
    disarmReplayShortcut()
    stopReplay()
    startRecordingPlayback(null)
    setHistoryOpen(false)
    setArchiveError('')
    if (id !== archiveJob?.id) setArchiveRequest({ id })
  }

  function returnToLive() {
    disarmReplayShortcut()
    stopReplay()
    startRecordingPlayback(null)
    setHistoryOpen(false)
    setArchiveRequest(null)
    setArchiveJob(null)
    setArchiveError('')
    const url = new URL(window.location.href)
    if (url.searchParams.has('history')) {
      url.searchParams.delete('history')
      window.history.replaceState(window.history.state, '', url)
    }
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
  }

  function newChat() {
    if (busy || job?.status === 'running' || archiveJob?.status === 'running') return
    reset()
    setLiveError('')
    setArchiveDraft('')
    returnToLive()
  }

  function stopReplay() {
    replayRequest.current?.abort()
    replayRequest.current = null
    setReplayLoading(false)
    stopReplayTimer.current?.()
    stopReplayTimer.current = null
    setReplay(null)
  }

  function disarmReplayShortcut() {
    shortcutRequest.current?.abort()
    shortcutRequest.current = null
    setShortcutLoading(false)
    setShortcutError('')
    setShortcutTurns([])
    setShortcutSource(null)
    setShortcutOffer(false)
    setArchiveDraft('')
    shortcutLanguage.current = null
    setReplayMode(null)
  }

  function toggleReplayShortcut() {
    const mode = displayedKind
    returnToLive()
    if (!replayMode) setReplayMode(mode)
  }

  function chooseMode(mode) {
    if (!replayMode) {
      selectKind(mode)
    } else if (mode !== replayMode) {
      returnToLive()
      setReplayMode(mode)
    }
  }

  async function toggleReplay() {
    if (replay || replayLoading) {
      stopReplay()
      return
    }
    const source = archiveJob || job
    if (source?.status !== 'completed') return
    startRecordingPlayback(null)
    let conversation = archivedChat
    if (!archiveJob) {
      setArchiveJob(source)
      setArchivedTurns(turns)
      conversation = archiveConversation(source, turns)
    }
    await playSavedSearch(source, conversation)
  }

  async function playSavedSearch(source, conversation, { onReady, onFinish } = {}) {
    const request = new AbortController()
    replayRequest.current = request
    setReplayLoading(true)
    const ids = source.calls.filter((call) => call.has_recording && hasTranscriptCard(call)).map((call) => call.id)
    if (source.callback_recording_id) ids.push(source.callback_recording_id)
    const recordings = await Promise.all(ids.map(async (id) => {
      try {
        const { duration_seconds: duration } = await api(`/jobs/${source.id}/calls/${id}/recording/status`, {
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(18_000)]), cache: 'no-store',
        })
        return Number.isFinite(duration) && duration > 0 ? [id, duration] : null
      } catch { return null }
    }))
    if (request.signal.aborted) return
    setReplayLoading(false)
    onReady?.()
    stopReplayTimer.current = replaySearch(source, conversation, new Map(recordings.filter(Boolean)), setReplay,
      onFinish ? () => onFinish(request.signal) : undefined)
  }

  async function acceptSavedSearch(utterance) {
    if (shortcutRequest.current) return
    setShortcutError('')
    const request = new AbortController()
    shortcutRequest.current = request
    setShortcutLoading(true)
    const next = [...shortcutTurns, { role: 'user', text: utterance }]
    setShortcutTurns(next)
    const options = { signal: AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]) }
    const reply = (text, lang) => {
      if (request.signal.aborted || !text?.trim()) return
      setShortcutTurns((previous) => [...previous, { role: 'assistant', text }])
      speak(text, lang)
    }
    try {
      let source = shortcutSource
      if (!source) {
        const featured = await api('/history/featured', options)
        const saved = featured.find((entry) => entry.kind === replayMode)
        if (!saved) throw new Error('There are no saved calls for this mode.')
        source = await api('/jobs/' + encodeURIComponent(saved.id), options)
        if (request.signal.aborted) return
        setShortcutSource(source)
      }
      const result = await assistantTurn({
        utterance, language, mode_hint: replayMode, saved_search_id: source.id,
        previous_reply_language: shortcutLanguage.current,
        awaiting_confirmation: shortcutOffer && !archiveJob,
        offered_businesses: shortcutOffer ? source.calls.map(({ name }) => name) : [],
        history: shortcutTurns.slice(-4).map(({ role, text }) => ({ role, text: text.slice(0, 500) })),
        job_status: replay ? 'running' : archiveJob ? 'completed' : null,
        job_id: archiveJob && !replay ? source.id : null,
      }, undefined, request.signal)
      if (request.signal.aborted) return
      shortcutLanguage.current = result.reply_language
      reply(result.reply, result.reply_language)
      if (result.intent === 'offer_saved_calls' && !archiveJob) setShortcutOffer(true)
      if (['search', 'decline_calls', 'reject_listings'].includes(result.intent)) setShortcutOffer(false)
      if (result.intent !== 'confirm_calls' || !shortcutOffer || archiveJob) return
      setShortcutOffer(false)
      const featuredCall = source.winner?.call_id || source.calls.find((call) =>
        call.transcript?.some((turn) => turn.role !== 'agent'))?.id
      await playSavedSearch(source, [], {
        onReady: () => {
          setArchiveJob(source)
          setArchiveCallId(featuredCall)
          setArchiveTranscriptOpen(true)
        },
        onFinish: async (signal) => {
          const lang = shortcutLanguage.current || language
          try {
            const { reply: summary } = await api('/assistant/notice', {
              method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
              body: JSON.stringify({ event: 'results', mode: source.kind, language: lang, job_id: source.id }),
            })
            if (!signal.aborted) reply(summary, lang)
          } catch {
            const summary = archiveConversation(source, savedConversation(source)).findLast((turn) => turn.phase === 'results')
            if (!signal.aborted && summary) reply(summary.text, lang)
          }
        },
      })
    } catch (error) {
      if (!request.signal.aborted) setShortcutError(error.message)
    } finally {
      if (shortcutRequest.current === request) {
        shortcutRequest.current = null
        setShortcutLoading(false)
      }
    }
  }

  function continueConversation(utterance) {
    if (replayMode) {
      void acceptSavedSearch(utterance)
      return
    }
    if (!archiveJob) {
      void accept(utterance)
      return
    }
    resumedMessage.current = utterance
    reset()
    lastAnnounced.current = archiveJob.status === 'completed' ? archiveJob.id : null
    setJob(archiveJob)
    setKind(archiveJob.kind)
    setDetails({ ...EMPTY, language: archiveJob.language || language })
    setSelectedCallId(archiveCallId)
    setTranscriptOpen(archiveTranscriptOpen)
    replaceTurns(archivedChat)
    try { localStorage.setItem(JOB_KEY, archiveJob.id) } catch {}
    returnToLive()
  }

  async function runSample(savedCall = false) {
    const spokenLanguage = replyLanguage.current
    reset()
    replyLanguage.current = spokenLanguage
    if (kind === 'general' && !savedCall) {
      replaceTurns(sampleConversation('general', GENERAL_SAMPLE.contacts.length))
      await start({ ...GENERAL_SAMPLE, language })
      return
    }
    const replay = await api('/demo/replays/sai-medical?language=' + encodeURIComponent(language), { method: 'POST' })
    setKind('pharmacy')
    replaceTurns(sampleConversation('pharmacy', replay.calls.length))
    showJob(replay)
  }

  async function clickSample() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      await runSample()
    } catch (error) {
      setLiveError(error.message)
    } finally {
      inFlight.current = false
      setBusy(false)
      inputRef.current?.focus({ preventScroll: true })
    }
  }

  async function prepare(next, mode, result, excludeJob = null) {
    const isGeneral = mode === 'general'
    const numbers = isGeneral ? next.business_numbers : next.pharmacy_phones
    const subject = isGeneral ? next.service : next.name
    const missing = REQUIRED_FIELDS[mode].filter((key) => !next[key] && !(key === 'locality' && numbers.length))
    if (!isGeneral && next.callback_requested && !next.callback_phone) missing.push('callback_phone')
    const needsScope = isGeneral && result.question_field === 'requirements' && result.reply?.trim()
    const field = needsScope || missing.includes(result.question_field) ? result.question_field : missing[0]
    if (field) {
      setAnswering(field)
      if (field === result.question_field && result.reply?.trim()) say(result.reply)
      else await announce('missing_details', { missing: [field], subject }, mode)
      return
    }

    setAnswering('')
    const canCall = isGeneral ? generalLive : live
    if (!canCall && !isGeneral) {
      await announce('calling_unavailable', {}, mode)
      return
    }
    let contacts = numbers.map((phone, index) => ({ phone, name: (isGeneral ? 'Business ' : 'Pharmacy ') + (index + 1) }))
    let region = ''
    if (!contacts.length) {
      const params = new URLSearchParams({ locality: next.locality })
      if (isGeneral) {
        params.set('service', subject)
        params.set('category', next.category || 'business')
        if (excludeJob) params.set('exclude_job', excludeJob)
      }
      setLookup({ phase: 'searching', subject, locality: next.locality })
      try {
        const pending = isGeneral
          ? businessLookup(params, (phase) => {
            if (phase === 'verifying') setLookup((current) => current && { ...current, phase })
          })
          : api('/pharmacies?' + params)
        const listings = await pending.finally(() => setLookup(null))
        contacts = listings.contacts.slice(0, 3)
        region = listings.region || ''
      } catch {
        await announce('lookup_unavailable', { subject, locality: next.locality }, mode)
        return
      }
    }
    if (!contacts.length) {
      setAnswering(isGeneral ? 'business_numbers' : 'pharmacy_phones')
      await announce('no_numbers', { subject, locality: next.locality, different_businesses: Boolean(excludeJob) }, mode)
      return
    }

    const { pharmacy_phones, business_numbers, callback_requested, ...request } = next
    const payload = {
      ...request, kind: mode, locality: next.locality || 'Provided contact numbers', region,
      name: subject, mode: 'live', contacts, callback_phone: callback_requested === false ? null : next.callback_phone || null,
    }
    if (isGeneral) Object.assign(payload, { strength: 'Service', form: 'Quote', quantity: 1, ranking: 'price' })
    setPlan(payload)
    offered.current = await announce(canCall ? 'call_offer' : 'calling_unavailable', {
      count: contacts.length, subject, locality: next.locality, different_businesses: Boolean(excludeJob),
      callback_last_four: payload.callback_phone?.slice(-4) || null,
    }, mode) && canCall
  }

  async function prepareAlternatives(previous) {
    const prior = previous.request_details
    if (!prior) return
    alternativeSource.current = previous.id
    offered.current = false
    setPlan(null)
    const next = {
      ...EMPTY, language, brief: previous.brief, service: prior.name, locality: prior.locality,
      budget: prior.budget, timing: prior.timing, calendar_date: prior.calendar_date, requirements: prior.requirements || '',
    }
    if (previous.requested_date_in_past || prior.timing === 'daily') {
      setDetails({ ...next, timing: '', calendar_date: null })
      setAnswering('timing')
      if (previous.requested_date_in_past) await announce('past_date', { date: prior.timing, subject: prior.name }, previous.kind)
      else await announce('missing_details', { missing: ['timing'], subject: prior.name }, previous.kind)
      return
    }
    setDetails(next)
    await prepare(next, previous.kind, {}, previous.id)
  }

  async function finishQueuedRetry(previous) {
    inFlight.current = true
    setBusy(true)
    try {
      if (!previous.stop_requested) await announce('results', {}, previous.kind, previous.id)
      await prepareAlternatives(previous)
    } catch (error) {
      setLiveError(error.message)
    } finally {
      inFlight.current = false
      setBusy(false)
      inputRef.current?.focus({ preventScroll: true })
    }
  }

  async function applyAction(result, awaitingConfirmation) {
    switch (result.intent) {
      case 'confirm_calls':
        if (awaitingConfirmation) await start(plan)
        return
      case 'decline_calls':
      case 'reject_listings':
        if (plan) {
          offered.current = false
          setPlan(null)
        }
        say(result.reply)
        return
      case 'stop_calls':
        queuedRetry.current = null
        if (job?.status === 'running') {
          setJob(await api('/jobs/' + job.id + '/stop', { method: 'POST' }))
          await announce('calls_stopped', { queued_calls_stopped: true }, job.kind)
        } else if (plan) {
          offered.current = false
          setPlan(null)
          await announce('calls_stopped', { plan_discarded: true })
        }
        return
      case 'call_status':
        if (job) await announce('call_status', {}, job.kind, job.id)
        else say(result.reply)
        return
      case 'retry_alternatives':
        if (job?.kind !== 'general') {
          say(result.reply)
        } else if (job.status === 'running') {
          queuedRetry.current = job.id
          await announce('retry_queued', {}, job.kind, job.id)
        } else {
          await prepareAlternatives(job)
        }
        return
      case 'reset_conversation':
      case 'change_mode': {
        if (job?.status === 'running') {
          await announce('call_already_running', {}, job.kind)
          return
        }
        const spokenLanguage = replyLanguage.current
        if (result.intent === 'change_mode' && result.mode !== kind) selectKind(result.mode)
        if (result.intent === 'reset_conversation') reset()
        replyLanguage.current = spokenLanguage
        say(result.reply)
        return
      }
      case 'change_language':
        if (result.reply_language !== 'hinglish') selectLanguage(result.reply_language)
        say(result.reply)
        return
      case 'run_sample':
      case 'replay_saved_call':
        if (job?.status === 'running') await announce('call_already_running', {}, job.kind)
        else await runSample(result.intent === 'replay_saved_call')
        return
      case 'show_activity':
        setPanelOpen(true)
        return
      case 'hide_activity':
        setPanelOpen(false)
        return
      case 'show_transcript':
        setPanelOpen(true)
        setTranscriptOpen(true)
        return
      case 'hide_transcript':
        setTranscriptOpen(false)
        return
      case 'select_call': {
        const target = job?.calls[result.selected_call - 1]
        if (!target) {
          await announce('call_not_found')
          return
        }
        if (!hasTranscriptCard(target)) return
        selectCall(target.id)
        return
      }
      case 'play_recording':
      case 'pause_recording': {
        const target = monitoredCall(job, selectedCallId)
        const callback = result.recording_target === 'callback'
        const play = result.intent === 'play_recording'
        if (!job || (!callback && play && !target?.has_recording)) {
          await announce('recording_unavailable')
          return
        }
        setPanelOpen(true)
        if (!callback && play) setTranscriptOpen(true)
        setAudioCommand({ play, callback, callId: target?.id })
        return
      }
      case 'chat':
        say(result.reply)
    }
  }

  async function accept(utterance) {
    if (inFlight.current) return
    if (!intakeReady) {
      setLiveError(intakeKeyMissing
        ? 'OpenAI API key not set. Open API key setup below.'
        : 'Live conversation is unavailable. Check that the backend is running.')
      return
    }
    inFlight.current = true
    announcementRevision.current += 1
    setBusy(true)
    setLiveError('')
    replaceTurns([...turnsRef.current, { role: 'user', text: utterance }])
    try {
      const awaitingConfirmation = Boolean(offered.current && plan && (plan.kind === 'general' ? generalLive : live))
      const continuingAlternative = Boolean(job && alternativeSource.current === job.id)
      let base = job?.status === 'completed' && !continuingAlternative ? { ...EMPTY, language } : details
      const known = Object.fromEntries(Object.entries(base).filter(([field, value]) =>
        value && ['name', 'strength', 'form', 'quantity', 'locality', 'service', 'category', 'budget', 'timing', 'requirements', 'ranking'].includes(field),
      ))
      if (typeof base.callback_requested === 'boolean') known.callback_requested = base.callback_requested
      const result = await assistantTurn({
        utterance, language, mode_hint: kind, awaiting_confirmation: awaitingConfirmation,
        offered_businesses: plan?.contacts.map(({ name }) => name) || [],
        previous_reply_language: replyLanguage.current, job_status: job?.status ?? null, job_id: job?.id ?? null,
        answering: job && !continuingAlternative ? null : answering || null,
        history: turns.slice(-4).map(({ role, text }) => ({ role, text: text.slice(0, 500) })),
        known: { ...known, has_callback: Boolean(base.callback_phone), has_numbers: Boolean((kind === 'general' ? base.business_numbers : base.pharmacy_phones).length) },
      }, ({ intent, mode, question_field: field, reply }) => {
        if (intent === 'search' && (job?.status === 'running' || !field || (mode === kind && (field === answering || known[field])))) return
        setStreamedReply(reply)
      })
      setStreamedReply('')
      replyLanguage.current = result.reply_language
      if (result.intent !== 'search') {
        await applyAction(result, awaitingConfirmation)
        return
      }
      if (job?.status === 'running') {
        await announce('call_already_running', {}, job.kind)
        return
      }

      if (kind !== result.mode) {
        base = { ...EMPTY, language }
        setKind(result.mode)
      }
      if (job && !continuingAlternative) {
        reset()
        replyLanguage.current = result.reply_language
        replaceTurns([{ role: 'user', text: utterance }])
      }
      const next = { ...base, brief: [base.brief, utterance].filter(Boolean).join('\n').slice(0, 1500) }
      const fields = result.mode === 'general'
        ? ['service', 'category', 'locality', 'timing', 'budget', 'requirements']
        : ['name', 'strength', 'form', 'locality', 'callback_phone', 'ranking']
      for (const key of fields) {
        if (result[key]?.trim()) next[key] = result[key].trim().slice(0, key === 'requirements' ? 450 : 120)
      }
      if (result.mode === 'pharmacy') {
        next.callback_requested = result.callback_requested ?? (result.callback_phone ? true : next.callback_requested)
        if (next.callback_requested === false) next.callback_phone = ''
      }
      if (result.mode === 'general' && result.timing) next.calendar_date = result.calendar_date
      if (result.mode === 'general' && (next.locality !== base.locality || next.service !== base.service)) {
        next.business_numbers = []
      }
      for (const key of ['business_numbers', 'pharmacy_phones']) {
        if (result[key].length) next[key] = result[key]
      }
      if (Number.isInteger(result.quantity) && result.quantity > 0 && result.quantity <= 100000) next.quantity = result.quantity
      offered.current = false
      setPlan(null)
      if (result.past_date) {
        setDetails({ ...next, timing: '', calendar_date: null })
        setAnswering('timing')
        await announce('past_date', { date: result.calendar_date, subject: next.service }, result.mode)
        return
      }
      setDetails(next)
      await prepare(next, result.mode, result, result.mode === 'general' && continuingAlternative ? job.id : null)
    } catch (error) {
      setLiveError(error.message)
    } finally {
      setStreamedReply('')
      inFlight.current = false
      setBusy(false)
      inputRef.current?.focus({ preventScroll: true })
    }
  }

  return <div className={`call-workspace${showPanel ? ' has-artifact' : ''}${showTranscripts ? ' has-transcripts' : ''}`}>
    <header className="voice-controls" aria-label="Workspace controls">
      <div className="voice-nav">
        <div className="voice-mode" role="group" aria-label="CallSaathi mode">
          {[['pharmacy', 'Pharmacy'], ['general', 'General']].map(([value, label]) => <button key={value} type="button" aria-pressed={displayedKind === value}
            disabled={busy || (!replayMode && (Boolean(archiveJob) || job?.status === 'running'))} onClick={() => chooseMode(value)}>{label}</button>)}
        </div>
        {canReplay && !replayMode && <button type="button" className="history-trigger replay-trigger" onClick={toggleReplay} aria-busy={replayLoading}
          aria-label={replayLoading ? 'Preparing replay…' : replay ? 'Stop replay' : 'Replay'}>
          {replayLoading ? <CircleNotch size={16} className="spin" /> : replay ? <Stop size={16} /> : <ArrowCounterClockwise size={16} />}
          <span>{replayLoading ? 'Preparing replay…' : replay ? 'Stop replay' : 'Replay'}</span>
        </button>}
        <button type="button" className="history-trigger" aria-haspopup="dialog" aria-expanded={historyOpen} aria-controls={historyOpen ? 'search-history' : undefined}
          onClick={() => setHistoryOpen((open) => !open)}>
          <ClockCounterClockwise size={17} /> History
        </button>
        {(shownTurns.length > 0 || job || archiveJob || plan || draft) && <button type="button"
          className="history-trigger new-chat-trigger" aria-label="New chat" title="New chat" onClick={newChat}
          disabled={busy || job?.status === 'running' || archiveJob?.status === 'running'}>
          <Plus size={17} weight="bold" />
        </button>}
        <button type="button" className="replay-shortcut" aria-label="Use saved calls"
          title={intakeKeyMissing ? 'OpenAI API key not set' : 'Use saved calls'}
          disabled={intakeKeyMissing} aria-pressed={Boolean(replayMode)} onClick={toggleReplayShortcut}>
          <span className="state-dot" aria-hidden="true" />
        </button>
      </div>
    </header>
    <main className="agent-page voice-first">
      <ModeHero kind={displayedKind} compact={turns.length > 0 || Boolean(job || archiveJob)} animate={!archiveJob && changedMode} />
      {archiveId && archiveId !== archiveJob?.id && <p className="saved-search-notice" role="status">
        {archiveError ? <>{archiveError}{' '}<button type="button" className="sample-button" onClick={returnToLive}>Dismiss</button></> : 'Opening saved search…'}
      </p>}
      {liveError && !replayMode && !archiveJob && <p className="form-error" role="alert">{liveError}</p>}
      {shortcutError && <p className="form-error" role="alert">{shortcutError}</p>}
      <Conversation turns={shownTurns} streamedReply={replayMode || archiveJob ? '' : streamedReply}
        containerRef={chatRef} label={archiveJob && !replayMode ? archiveLabel : undefined} />
      {!replayMode && !archiveJob && lookup && <SearchProgress lookup={lookup} language={language} />}
      {displayedContacts.length > 0 && <ul className="found-pharmacies" aria-label={displayedKind === 'general' ? 'Business phone numbers' : 'Pharmacy phone numbers'}>
        {displayedContacts.map((item) => <li key={item.phone}>
          <span className="location-icon"><Storefront size={18} /></span>
          <span><strong>{item.name}</strong><span>{contactNumberLabel(item, archiveJob || job)}</span></span>
          {item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer" aria-label={`Source for ${item.name}`}>Source</a>}
        </li>)}
      </ul>}
      <VoiceBox key={replayMode || archiveJob?.id || kind} busy={busy || shortcutLoading} disabled={intakeKeyMissing}
        searching={!replayMode && !archiveJob && Boolean(lookup)}
        draft={replayMode || archiveJob ? archiveDraft : draft} setDraft={replayMode || archiveJob ? setArchiveDraft : setDraft}
        onSend={continueConversation} inputRef={inputRef} kind={displayedKind} />
      {intakeKeyMissing ? <KeySetup /> : <p id="wispr-note" className="dictation-help">
        Dictate with <strong>Wispr Flow</strong>. Hold <kbd>Ctrl</kbd> + <kbd>Win</kbd> on Windows, speak, then release. Your words send automatically.
      </p>}
      {intakeReady && !archiveJob && !replayMode && !turns.length && <p className="dictation-example">
        {kind === 'general' ? 'Try “I need birthday decorations in Pune”.' : 'Try “Find 10 Dolo 650 mg tablets near Pune”.'}
        {' '}<button className="sample-button" type="button" disabled={busy || job?.status === 'running'} onClick={clickSample}>Run sample</button>
      </p>}
    </main>
    {(job || archiveJob) && <aside className="call-artifact" inert={!showPanel} aria-hidden={!showPanel} aria-label="Call activity">
      {job && <div className="call-artifact-content" hidden={Boolean(archiveJob)}>
        <CallMonitor job={job} connection={connection} selectedCallId={selectedCallId} onSelectCall={selectCall}
          transcriptOpen={transcriptOpen} transcriptId={liveTranscriptId} audioCommand={audioCommand} onPlayback={startRecordingPlayback} />
      </div>}
      {displayedArchive && <div className="call-artifact-content">
        <CallMonitor job={displayedArchive} connection={archiveConnection} selectedCallId={archiveCallId}
          onSelectCall={selectArchivedCall}
          transcriptOpen={archiveTranscriptOpen} transcriptId={archiveTranscriptId} onPlayback={startRecordingPlayback} />
      </div>}
    </aside>}
    {(job || archiveJob) && <aside className="transcript-dock" inert={!showTranscripts} aria-hidden={!showTranscripts} aria-label="Call transcripts">
      <h2 className="transcript-dock-heading">Transcripts</h2>
      <div className="transcript-dock-scroll">
        {job && <div className="transcript-stack" hidden={Boolean(archiveJob)}>
          <CallTranscripts job={job} selectedCallId={selectedCallId} transcriptId={liveTranscriptId}
            expanded={transcriptOpen} onSelectCall={selectCall} onCollapse={() => setTranscriptOpen(false)}
            audioCommand={audioCommand} onPlayback={startRecordingPlayback} />
        </div>}
        {displayedArchive && <div className="transcript-stack">
          <CallTranscripts key={replay ? 'replay' : archiveJob.id} job={displayedArchive} selectedCallId={archiveCallId}
            transcriptId={archiveTranscriptId} replaying={Boolean(replay)}
            expanded={archiveTranscriptOpen} onSelectCall={selectArchivedCall} onCollapse={() => setArchiveTranscriptOpen(false)}
            onPlayback={startRecordingPlayback} />
        </div>}
      </div>
    </aside>}
    {historyOpen && <History currentId={archiveJob?.id} onOpen={openSavedSearch} onClose={() => setHistoryOpen(false)}
      onReturnToLive={archiveJob ? returnToLive : undefined} />}
  </div>
}

createRoot(document.getElementById('root')).render(<App />)
