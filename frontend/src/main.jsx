import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AddressBook, ArrowRight, ArrowUpRight, Check, CircleNotch,
  Phone, Plus, Storefront, Trash, Waveform, X,
} from '@phosphor-icons/react'
import '@fontsource-variable/manrope'
import '@fontsource-variable/space-grotesk'
import { api, useJobStream } from './api.js'
import { CallMonitor } from './monitor.jsx'
import { Composer } from './composer.jsx'
import './styles.css'

const MAX_CONTACTS = 3
const LAST_JOB_KEY = 'callsaathi.lastJobId'
const EMPTY_BRIEF = { brief: '', name: '', strength: '', form: '', quantity: '', locality: '', callback_phone: '', ranking: '', language: 'en-IN' }
const DEMO_BRIEF = {
  brief: 'Find 10 Dolo 650 mg tablets near Indiranagar, Bengaluru. Check the price and when I can pick them up.',
  name: 'Dolo', strength: '650 mg', form: 'Tablet', quantity: '10', locality: 'Indiranagar, Bengaluru', callback_phone: '+12025550104', ranking: 'pickup',
}
const DEMO_CONTACTS = [
  { name: 'Indiranagar Pharmacy', phone: '+12025550101' },
  { name: 'Oak Street Pharmacy', phone: '+12025550102' },
  { name: 'Lakeview Chemist', phone: '+12025550103' },
]
const OWN_NUMBERS = 'Use my numbers'
const MEDICINES = [
  { name: 'Dolo', strength: '650 mg', form: 'Tablet' },
  { name: 'Crocin', strength: '500 mg', form: 'Tablet' },
  { name: 'Cetirizine', strength: '10 mg', form: 'Tablet' },
  { name: 'Pantoprazole', strength: '40 mg', form: 'Tablet' },
]
const CHOICES = {
  strength: ['5 mg', '10 mg', '20 mg', '40 mg', '250 mg', '500 mg', '650 mg'],
  form: ['Tablet', 'Capsule', 'Syrup', 'Drops'],
  quantity: ['5', '10', '15', '20', '30'],
  locality: ['Bengaluru', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune', OWN_NUMBERS],
  ranking: ['Lowest price', 'Fastest pickup'],
}
const QUESTIONS = [
  ['name', 'Which medicine should I look for?', 'कौन सी दवा ढूँढूँ?'],
  ['strength', 'What strength is on the prescription?', 'पर्चे पर दवा की कितनी ताकत लिखी है?'],
  ['form', 'Is it a tablet, capsule, syrup, or another form?', 'टैबलेट, कैप्सूल, सिरप या कोई और प्रकार?'],
  ['quantity', 'How many do you need?', 'कितनी चाहिए?'],
  ['locality', 'Which neighbourhood or city should I search in?', 'किस इलाके या शहर में ढूँढूँ?'],
  ['ranking', 'Should I prioritise lowest price or fastest pickup?', 'कम कीमत ज़रूरी है या जल्दी पिकअप?'],
  ['callback_phone', 'What number should I call with the result?', 'नतीजा बताने के लिए किस नंबर पर कॉल करूँ?'],
]
const AMOUNTS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20, एक: 1, दो: 2, तीन: 3, चार: 4, पाँच: 5, पांच: 5, दस: 10, बीस: 20 }
const SPOKEN_DIGITS = { ...AMOUNTS, zero: 0, oh: 0, शून्य: 0, जीरो: 0, ज़ीरो: 0, छह: 6, छः: 6, सात: 7, आठ: 8, नौ: 9 }

function TypingPrompt({ text }) {
  const [length, setLength] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLength(text.length)
      return
    }
    let count = 0
    const timer = setInterval(() => {
      count = Math.min(count + 2, text.length)
      setLength(count)
      if (count === text.length) clearInterval(timer)
    }, 18)
    return () => clearInterval(timer)
  }, [text])
  return <p className="intake-question" id="intake-question">
    <span className="sr-only" role="status">{text}</span>
    <span aria-hidden="true">{text.slice(0, length)}{length < text.length && <i className="typing-cursor" />}</span>
  </p>
}

let nextContactKey = 0
function createRow(contact = {}) {
  nextContactKey += 1
  return { key: nextContactKey, name: contact.name || '', phone: contact.phone || '', address: contact.address || '', savedId: contact.id ?? null }
}

function asciiDigits(value) {
  return value.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
}

function normalizePhone(phone) {
  const spoken = asciiDigits(phone.trim().toLowerCase()).replace(/^(?:plus|प्लस)\s+/, '+ ')
  const number = spoken.split(/[\s().-]+/).map((token) =>
    Object.hasOwn(SPOKEN_DIGITS, token) && SPOKEN_DIGITS[token] < 10 ? String(SPOKEN_DIGITS[token]) : token,
  ).join('')
  return /^[6-9]\d{9}$/.test(number) ? `+91${number}` : number
}

function isPhone(phone) {
  return /^\+[1-9]\d{7,14}$/.test(normalizePhone(phone))
}

function SavedContacts({ dialogRef, contacts, loading, error, onReload, onAdd, onDelete, canAdd, rows }) {
  const [deleting, setDeleting] = useState(null)
  async function deleteContact(contact) {
    setDeleting(contact.id)
    try {
      await onDelete(contact.id)
    } finally {
      setDeleting(null)
    }
  }

  return (
    <dialog className="contact-dialog" ref={dialogRef} aria-labelledby="contact-title" onClick={(event) => {
      if (event.target === event.currentTarget) dialogRef.current.close()
    }}>
      <div className="dialog-inner">
        <div className="dialog-heading">
          <div><h2 id="contact-title">Saved pharmacies</h2><p>Choose up to {MAX_CONTACTS} pharmacies for this request.</p></div>
          <button className="icon-button" type="button" aria-label="Close saved pharmacies" autoFocus onClick={() => dialogRef.current.close()}><X size={19} /></button>
        </div>
        {loading && <p role="status" className="dialog-empty">Loading saved pharmacies…</p>}
        {!loading && error && <div className="dialog-empty" role="alert"><p>{error}</p><button className="secondary-button" type="button" onClick={onReload}>Try again</button></div>}
        {!loading && !error && !contacts.length && <p className="dialog-empty">Save a pharmacy from the call desk to see it here.</p>}
        <ul className="saved-list">
          {contacts.map((contact) => {
            const added = rows.some((row) => normalizePhone(row.phone) === normalizePhone(contact.phone))
            return <li key={contact.id}>
              <span className="location-icon"><Storefront size={19} /></span>
              <span className="saved-name"><strong>{contact.name}</strong><span>{contact.phone}</span></span>
              <button className="secondary-button small-button" type="button" disabled={added || !canAdd} onClick={() => onAdd(contact)}>{added ? <><Check size={15} /> Added</> : <><Plus size={15} /> Add</>}</button>
              <button className="icon-button" type="button" disabled={deleting !== null} aria-label={`Delete ${contact.name} from saved pharmacies`} onClick={() => deleteContact(contact)}>{deleting === contact.id ? <CircleNotch className="spin" size={17} /> : <Trash size={17} />}</button>
            </li>
          })}
        </ul>
        {!canAdd && <p role="status" className="field-note">This request already has {MAX_CONTACTS} pharmacies.</p>}
      </div>
    </dialog>
  )
}

function App() {
  const [fields, setFields] = useState(EMPTY_BRIEF)
  const [rows, setRows] = useState(() => [createRow()])
  const [mode, setMode] = useState('live')
  const [service, setService] = useState('connecting')
  const [liveAvailable, setLiveAvailable] = useState(false)
  const [contacts, setContacts] = useState([])
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsError, setContactsError] = useState('')
  const [formError, setFormError] = useState('')
  const [contactNotice, setContactNotice] = useState('')
  const [saving, setSaving] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [restoring, setRestoring] = useState(true)
  const [job, setJob] = useState(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [jobLanguage, setJobLanguage] = useState(null)
  const dialogRef = useRef(null)
  const monitorRef = useRef(null)
  const panelToggleRef = useRef(null)
  const submissionVersion = useRef(0)
  const [messages, setMessages] = useState([])
  const [callbackDraft, setCallbackDraft] = useState('')
  const [thinking, setThinking] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')
  const [discovery, setDiscovery] = useState({ status: 'idle' })
  const [manual, setManual] = useState(false)
  const [voice, setVoice] = useState(false)
  const lookupVersion = useRef(0)
  const question = fields.brief && QUESTIONS.find(([field]) => !fields[field]?.trim())
  const acceptSnapshot = useCallback((snapshot) => setJob(snapshot), [])
  const jobFinished = job?.status === 'completed'
  const connection = useJobStream(job?.id, jobFinished, acceptSnapshot)
  const isRunning = submitting || (job && !jobFinished)
  const canAdd = rows.some((row) => !row.name && !row.phone) || rows.length < MAX_CONTACTS

  useEffect(() => {
    setPanelOpen(Boolean(job?.id))
  }, [job?.id])

  const checkService = useCallback(async () => {
    setService('connecting')
    try {
      const config = await api('/config')
      setLiveAvailable(config.live_available === true)
      if (!config.live_available) setMode('demo')
      setService('available')
    } catch {
      setLiveAvailable(false)
      setMode('demo')
      setService('offline')
    }
  }, [])

  const refreshContacts = useCallback(async () => {
    setContactsLoading(true)
    setContactsError('')
    try {
      setContacts(await api('/contacts'))
    } catch (error) {
      setContactsError(error.message)
    } finally {
      setContactsLoading(false)
    }
  }, [])

  useEffect(() => { checkService() }, [checkService])

  useEffect(() => {
    if (service !== 'available') return
    let savedJobId
    try {
      savedJobId = window.localStorage.getItem(LAST_JOB_KEY)
    } catch {}
    if (!savedJobId) {
      setRestoring(false)
      return
    }

    let active = true
    const versionAtRestore = submissionVersion.current
    api(`/jobs/${encodeURIComponent(savedJobId)}`).then((snapshot) => {
      if (active && submissionVersion.current === versionAtRestore && snapshot?.id === savedJobId) {
        setJob((current) => current || snapshot)
      }
    }).catch((error) => {
      if (!active || error.status !== 404) return
      try {
        if (window.localStorage.getItem(LAST_JOB_KEY) === savedJobId) window.localStorage.removeItem(LAST_JOB_KEY)
      } catch {
        // The desk still works when browser storage is unavailable.
      }
    }).finally(() => {
      if (active) setRestoring(false)
    })
    return () => { active = false }
  }, [service])

  function updateField(event) {
    const { name, value } = event.target
    setFields((previous) => ({ ...previous, [name]: value }))
    setFormError('')
  }

  function fillExample() {
    lookupVersion.current += 1
    setFields({ ...EMPTY_BRIEF, ...DEMO_BRIEF, language: fields.language })
    setRows(DEMO_CONTACTS.map(createRow))
    setMode('demo')
    setMessages([{ role: 'user', text: DEMO_BRIEF.brief }])
    setDiscovery({ status: 'ready', source: 'Demo', requested: DEMO_BRIEF.locality })
    setCallbackDraft('')
    setJob(null)
    setFormError('')
    setContactNotice('')
    setManual(false)
    setVoice(false)
  }

  function newSearch() {
    lookupVersion.current += 1
    setFields({ ...EMPTY_BRIEF, language: fields.language })
    setRows([createRow()])
    setJob(null)
    setMessages([])
    setCallbackDraft('')
    setMode(liveAvailable ? 'live' : 'demo')
    setDiscovery({ status: 'idle' })
    setFormError('')
    setManual(false)
    setVoice(false)
    setStopError('')
    try { window.localStorage.removeItem(LAST_JOB_KEY) } catch {}
  }

  async function discover(locality) {
    const version = ++lookupVersion.current
    setDiscovery({ status: 'loading', requested: locality })
    try {
      const result = await api('/pharmacies?locality=' + encodeURIComponent(locality))
      if (lookupVersion.current !== version) return
      const found = result.contacts.slice(0, MAX_CONTACTS)
      setRows((current) => current.some((row) => row.name || row.phone) || !found.length ? current : found.map(createRow))
      setDiscovery({ status: 'ready', source: result.source, area: result.area, requested: locality, contacts: result.contacts })
    } catch (error) {
      if (lookupVersion.current === version) setDiscovery({ status: 'error', error: error.message, requested: locality })
    }
  }

  function speak(text) {
    const speech = window.speechSynthesis
    if (!speech || !window.SpeechSynthesisUtterance) return
    const local = speech.getVoices().find((item) => item.localService && item.lang.toLowerCase().startsWith(fields.language.slice(0, 2)))
    if (!local) return
    speech.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.voice = local
    utterance.lang = fields.language
    speech.speak(utterance)
  }

  async function sendAnswer(value, fromMic = false, medicine) {
    if (thinking || isRunning || !value.trim()) return
    setFormError('')
    const starting = !fields.brief || jobFinished
    const next = starting ? { ...EMPTY_BRIEF, language: fields.language } : { ...fields }
    const [field, english, hindi] = starting ? [] : question || []
    if (starting || field === 'name') {
      setThinking(true)
      try {
        const result = medicine || await api('/intake', { method: 'POST', body: JSON.stringify({ brief: value }) })
        for (const key of ['name', 'strength', 'form', 'quantity', 'locality', 'ranking']) {
          if (!next[key] && result[key]) next[key] = String(result[key])
        }
        if (starting || !next.name) next.brief = value
        else next.brief = (next.brief + '\n' + value).slice(0, 1500)
      } catch (error) {
        setFormError(error.message)
        return
      } finally {
        setThinking(false)
      }
    } else if (field) {
      if (field === 'quantity') {
        const translated = asciiDigits(value)
        const numbers = translated.match(/(?<!\w)[+-]?\d+(?:\.\d+)?\b/g) || []
        const word = value.toLowerCase().match(/^[\p{L}\p{M}]+/u)?.[0]
        const amount = numbers.length === 1 && /^\d+$/.test(numbers[0]) ? Number(numbers[0])
          : numbers.length === 0 && word ? AMOUNTS[word] : null
        if (!Number.isInteger(amount) || amount < 1 || amount > 100000) {
          setFormError('Enter a quantity, like 10.')
          return
        }
        next[field] = String(amount)
      } else if (field === 'ranking') {
        if (/low|cheap|price|discount|कम|सस्त|कीमत/i.test(value)) next.ranking = 'price'
        else if (/fast|pickup|soon|no preference|any|quick|जल्दी|समय/i.test(value)) next.ranking = 'pickup'
        else {
          setFormError('Choose lowest price or fastest pickup.')
          return
        }
      } else if (field === 'callback_phone') {
        if (!isPhone(value)) {
          setFormError('Enter the callback number with country code, or a 10-digit Indian mobile number.')
          return
        }
        next[field] = normalizePhone(value)
      } else if (field === 'locality' && value === OWN_NUMBERS) {
        next.locality = 'Provided pharmacy numbers'
        lookupVersion.current += 1
        setRows([createRow()])
        setManual(true)
        setDiscovery({ status: 'idle' })
      } else {
        next[field] = value.slice(0, 120)
      }
    } else {
      return
    }

    if (jobFinished) newSearch()
    setFields(next)
    setCallbackDraft('')
    if (fromMic) setVoice(true)
    setMessages((previous) => [...(starting ? [] : previous), ...(field ? [{ role: 'assistant', text: fields.language === 'hi-IN' ? hindi : english }] : []), { role: 'user', text: value }])
    const nextQuestion = QUESTIONS.find(([key]) => !next[key]?.trim())
    if ((voice || fromMic) && nextQuestion) speak(nextQuestion[fields.language === 'hi-IN' ? 2 : 1])
    if (next.locality && value !== OWN_NUMBERS && (starting || next.locality !== fields.locality)) discover(next.locality)
  }

  async function stopSearch() {
    setStopping(true)
    setStopError('')
    try {
      const result = await api(`/jobs/${encodeURIComponent(job.id)}/stop`, { method: 'POST' })
      if (result.stop_requested) setJob((current) => current?.id === result.id && current.status !== 'completed' ? result : current)
    } catch (error) {
      setStopError(error.message)
    } finally {
      setStopping(false)
    }
  }

  function updateRow(key, property, value) {
    setRows((previous) => previous.map((row) => row.key === key ? { ...row, [property]: value, savedId: null } : row))
    setContactNotice('')
    setFormError('')
  }

  function addSaved(contact) {
    setRows((previous) => {
      const empty = previous.find((row) => !row.name && !row.phone)
      if (empty) return previous.map((row) => row.key === empty.key ? { ...createRow(contact), key: row.key } : row)
      return previous.length < MAX_CONTACTS ? [...previous, createRow(contact)] : previous
    })
    setContactNotice('')
  }

  function openContacts() {
    dialogRef.current.showModal()
    refreshContacts()
  }

  async function saveContact(row) {
    if (!isPhone(row.phone)) {
      setContactNotice('Enter a valid phone number to save it.')
      return
    }
    setContactNotice('')
    setSaving(row.key)
    try {
      const contact = await api('/contacts', { method: 'POST', body: JSON.stringify({ name: row.name.trim() || 'Pharmacy ' + normalizePhone(row.phone).slice(-4), phone: normalizePhone(row.phone) }) })
      setContacts((previous) => [...previous.filter((saved) => saved.id !== contact.id), contact])
      setRows((previous) => previous.map((current) => current.key === row.key && current.name === row.name && current.phone === row.phone ? { ...current, savedId: contact.id } : current))
      setContactNotice(`${contact.name} saved.`)
    } catch (error) {
      setContactNotice(error.message)
    } finally {
      setSaving(null)
    }
  }

  async function deleteContact(id) {
    try {
      await api(`/contacts/${encodeURIComponent(id)}`, { method: 'DELETE' })
      setContacts((previous) => previous.filter((contact) => contact.id !== id))
      setRows((previous) => previous.map((row) => row.savedId === id ? { ...row, savedId: null } : row))
    } catch (error) {
      setContactsError(error.message)
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (isRunning || restoring) return
    const selected = rows.filter((row) => row.name.trim() || row.phone.trim())
    const callbackPhone = normalizePhone(fields.callback_phone)
    if (!selected.length || selected.some((row) => !isPhone(row.phone))) {
      setFormError('Enter a valid phone number for each pharmacy.')
      return
    }
    const recipients = selected.map((row, index) => ({ name: row.name.trim() || `Pharmacy ${index + 1}`, phone: normalizePhone(row.phone) }))
    if (new Set(recipients.map((row) => row.phone)).size !== recipients.length) {
      setFormError('Use a different phone number for each pharmacy.')
      return
    }
    if (!isPhone(callbackPhone)) {
      setFormError('Enter a valid callback number, with the country code for numbers outside India.')
      return
    }
    if (!['brief', 'name', 'strength', 'form', 'locality'].every((field) => fields[field].trim())) {
      setFormError('Fill in the brief, medicine details, and pickup area.')
      return
    }

    submissionVersion.current += 1
    setSubmitting(true)
    setFormError('')
    try {
      const snapshot = await api('/jobs', {
        method: 'POST',
        body: JSON.stringify({
          ...Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, value.trim()])),
          quantity: Number(fields.quantity), callback_phone: callbackPhone, contacts: recipients, mode,
        }),
      })
      setJobLanguage(fields.language)
      setJob(snapshot)
      try {
        window.localStorage.setItem(LAST_JOB_KEY, snapshot.id)
      } catch {
        // A denied storage write does not affect this session's call updates.
      }
    } catch (error) {
      setFormError(error.message)
    } finally {
      setSubmitting(false)
    }
  }

  const questionText = question ? question[fields.language === 'hi-IN' ? 2 : 1] : ''
  const ready = fields.brief && !question
  const visibleRows = rows.filter((row) => row.name || row.phone)
  const alternatives = (discovery.contacts || []).filter((contact) => !visibleRows.some((row) => normalizePhone(row.phone) === contact.phone))
  const currentStep = jobFinished || !fields.brief ? 'name' : question?.[0]
  const canAnswer = !restoring && !isRunning && !thinking && service === 'available'
  const intakePrompt = currentStep === 'name' && (!questionText || jobFinished)
    ? (fields.language === 'hi-IN' ? 'कौन सी दवा ढूँढूँ?' : 'Which medicine should I look for?')
    : questionText

  return (
    <div className={job && panelOpen ? 'call-workspace has-artifact' : 'call-workspace'}>
    <main className="agent-page">
      <div className="agent-top">
        {fields.brief || job ? <button className="text-button" type="button" onClick={newSearch} disabled={isRunning || thinking}>New request</button> : <span />}
        <div className="agent-top-actions">
        {job && <button className="text-button" type="button" ref={panelToggleRef} aria-expanded={panelOpen} aria-controls="call-artifact" onClick={() => setPanelOpen((open) => !open)}>
          <Waveform size={17} /> {panelOpen ? 'Hide activity' : 'Show activity'}
        </button>}
        <label className="agent-language"><span className="sr-only">Call language</span>
          <select aria-label="Call language" name="language" value={fields.language} onChange={updateField} disabled={isRunning || thinking}>
            <option value="en-IN">English</option><option value="hi-IN">हिन्दी</option>
          </select>
        </label>
        </div>
      </div>
      <header className="agent-hero">
        <div className="agent-brand-mark"><Waveform size={30} weight="bold" /></div>
        <h1>CallSaathi<span>.</span></h1>
        {!fields.brief && !job && <p>Tell me what medicine you need. I’ll call pharmacies for you.</p>}
      </header>

      {service === 'offline' && <div className="service-error" role="alert">
        <span>Couldn’t connect to the call service.</span><button type="button" className="text-button" onClick={checkService}>Retry</button>
      </div>}

      {(!job || jobFinished) && <>
        {!job && messages.length > 0 && <section className="intake-history" aria-label="Your conversation">
          {messages.map(({ role, text }, index) => <p className={'intake-message intake-' + role} key={index}>{text}</p>)}
        </section>}
        {currentStep && <section className="intake-panel" aria-labelledby="intake-question">
          <TypingPrompt key={intakePrompt} text={intakePrompt} />
          {currentStep === 'name' && <div className="intake-options">
            {MEDICINES.map((medicine) => {
              const label = medicine.name + ' ' + medicine.strength
              return <button className="secondary-button" key={label} type="button" disabled={!canAnswer} onClick={() => sendAnswer(label, false, medicine)}>{label}</button>
            })}
          </div>}
          {CHOICES[currentStep] && <div className="intake-options">
            {CHOICES[currentStep].map((option) => <button className="secondary-button" key={option} type="button" disabled={!canAnswer} onClick={() => sendAnswer(option)}>{option}</button>)}
          </div>}
          {currentStep === 'callback_phone' && <form className="callback-entry" onSubmit={(event) => { event.preventDefault(); sendAnswer(callbackDraft) }}>
            <input type="tel" autoComplete="tel" aria-label="Callback number" placeholder="+91 phone number" maxLength={25} value={callbackDraft}
              onChange={(event) => setCallbackDraft(event.target.value)} disabled={!canAnswer} required />
            <button className="secondary-button" type="submit" disabled={!canAnswer || !callbackDraft.trim()}>Continue</button>
          </form>}
          {currentStep !== 'ranking' && <Composer key={currentStep} onSend={sendAnswer} language={fields.language} disabled={!canAnswer} />}
          {thinking && <div className="typing-dots" role="status" aria-label="CallSaathi is checking your request"><i /><i /><i /></div>}
        </section>}
        {!fields.brief && !job && <div className="agent-sample">
          <button className="text-button" type="button" onClick={fillExample} disabled={thinking || restoring}>Load sample <ArrowUpRight size={13} /></button>
        </div>}
        {formError && <p className="form-error" role="alert">{formError}</p>}
      </>}

      {!job && (ready || (fields.locality && (manual || discovery.status !== 'idle'))) && <section className="agent-review" aria-labelledby="pharmacies-heading">
        <div className="agent-review-heading">
          <h2 id="pharmacies-heading">Pharmacies</h2>
          {discovery.source && <span>{discovery.source === 'OpenStreetMap' ? <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a> : discovery.source}</span>}
        </div>
        {discovery.status === 'loading' && <p className="discovery-status" role="status"><CircleNotch className="spin" size={16} /> Finding numbers near {discovery.requested}…</p>}
        {discovery.status === 'error' && <p className="discovery-status" role="status">{discovery.error} <button className="text-button" type="button" onClick={() => discover(fields.locality)}>Retry lookup</button></p>}
        {!manual && discovery.area && visibleRows.some((row) => discovery.contacts?.some((contact) => contact.phone === row.phone)) && <p className="discovery-status">Listed near {discovery.area}. Calls check current stock.</p>}
        {discovery.status === 'ready' && discovery.source !== 'Demo' && !discovery.contacts?.length && <p className="discovery-status">No listed pharmacy numbers found near {discovery.area || fields.locality}.</p>}
        {!visibleRows.length && fields.locality && discovery.status !== 'loading' && <a className="text-button" href={'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent('Pharmacies near ' + fields.locality)} target="_blank" rel="noreferrer">Find numbers on Google Maps <ArrowUpRight size={14} /></a>}
        {visibleRows.length > 0 && !manual && <ul className="found-pharmacies">
          {visibleRows.map((row, index) => <li key={row.key}>
            <span className="location-icon"><Storefront size={18} /></span>
            <span><strong>{row.name || `Pharmacy ${index + 1}`}</strong><span>{row.phone}{row.address ? ' · ' + row.address : ''}</span></span>
            <button className="icon-button" type="button" aria-label={'Remove ' + (row.name || `pharmacy ${index + 1}`)} onClick={() => setRows((previous) => previous.filter((item) => item.key !== row.key))}><X size={16} /></button>
          </li>)}
        </ul>}
        {!manual && alternatives.length > 0 && <details className="agent-details">
          <summary>Other listed pharmacies ({alternatives.length})</summary>
          {visibleRows.length >= MAX_CONTACTS && <p className="discovery-status">Remove a selected pharmacy to add a different one.</p>}
          <ul className="found-pharmacies">{alternatives.map((contact) => <li key={contact.phone}>
            <span className="location-icon"><Storefront size={18} /></span>
            <span><strong>{contact.name}</strong><span>{contact.phone}{contact.address ? ' · ' + contact.address : ''}</span></span>
            <button className="icon-button" type="button" aria-label={'Add ' + contact.name} disabled={!canAdd} onClick={() => addSaved(contact)}><Plus size={16} /></button>
          </li>)}</ul>
        </details>}
        <div className="agent-review-actions">
          <button className="text-button" type="button" onClick={() => {
            if (!manual) {
              lookupVersion.current += 1
              if (discovery.status === 'loading') setDiscovery({ status: 'idle' })
              setRows([createRow()])
            }
            setManual((value) => !value)
          }}>{manual ? 'Done entering numbers' : 'Use my numbers'}</button>
          <button className="text-button" type="button" onClick={openContacts}><AddressBook size={16} /> Saved</button>
        </div>
        {manual && <div className="pharmacy-list">
          {rows.map((row, index) => <div className="pharmacy-row phone-only-row" key={row.key}>
            <span className="pharmacy-symbol"><Storefront size={18} /></span>
            <input aria-label={'Pharmacy ' + (index + 1) + ' phone number'} type="tel" value={row.phone} maxLength={25}
              placeholder="+91 phone number" onChange={(event) => updateRow(row.key, 'phone', event.target.value)} />
            <button className="icon-button save-button" type="button" title="Save contact" aria-label={'Save pharmacy ' + (index + 1) + ' to contacts'}
              onClick={() => saveContact(row)} disabled={Boolean(row.savedId) || saving !== null}>
              {row.savedId ? <Check size={18} /> : <AddressBook size={18} />}
            </button>
            <button type="button" className="icon-button remove-button" aria-label={'Remove pharmacy ' + (index + 1)}
              onClick={() => setRows((previous) => previous.filter((item) => item.key !== row.key))}><X size={17} /></button>
          </div>)}
          {rows.length < MAX_CONTACTS && <button className="text-button" type="button" onClick={() => setRows((previous) => [...previous, createRow()])}><Plus size={16} /> Add pharmacy</button>}
        </div>}
        {contactNotice && <p className="contact-notice" role="status">{contactNotice}</p>}
        {ready && <form className="agent-dispatch" onSubmit={submit}>
          <p>{fields.quantity} {fields.form} · {fields.name} {fields.strength} · {fields.locality}</p>
          <button className="primary-button" type="submit" disabled={!visibleRows.length || isRunning || service !== 'available'}>
            <Phone size={17} weight="fill" /> {mode === 'demo' ? 'Start demo calls' : 'Call ' + visibleRows.length + (visibleRows.length === 1 ? ' pharmacy' : ' pharmacies')} <ArrowRight size={18} />
          </button>
        </form>}
      </section>}

      <SavedContacts dialogRef={dialogRef} contacts={contacts} loading={contactsLoading} error={contactsError}
        onReload={refreshContacts} onAdd={addSaved} onDelete={deleteContact} canAdd={canAdd} rows={rows} />
    </main>
    {job && <aside className="call-artifact" id="call-artifact" hidden={!panelOpen} aria-label="Call activity">
      <CallMonitor job={job} language={job.language || jobLanguage} connection={connection} monitorRef={monitorRef} onStop={stopSearch} onClose={() => {
        setPanelOpen(false)
        panelToggleRef.current?.focus()
      }} stopping={stopping} stopError={stopError} />
    </aside>}
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)

