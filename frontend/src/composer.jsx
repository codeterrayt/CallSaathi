import React, { useEffect, useRef, useState } from 'react'
import { Microphone, Square } from '@phosphor-icons/react'

export function Composer({ onSend, language, disabled }) {
  const recognitionRef = useRef(null)
  const [listening, setListening] = useState(false)
  const [preview, setPreview] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => () => {
    const active = recognitionRef.current
    recognitionRef.current = null
    active?.abort()
  }, [])

  function toggleMic() {
    if (recognitionRef.current) {
      const active = recognitionRef.current
      recognitionRef.current = null
      active.abort()
      setListening(false)
      setPreview('')
      return
    }
    setNotice('')
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!window.isSecureContext || !Recognition) {
      setNotice('The browser mic needs Chrome on localhost or HTTPS. You can also choose an answer above.')
      return
    }
    window.speechSynthesis?.cancel()
    const recognition = new Recognition()
    recognition.lang = language
    recognition.interimResults = true
    recognitionRef.current = recognition
    recognition.onstart = () => {
      if (recognitionRef.current === recognition) setListening(true)
    }
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return
      const result = Array.from(event.results, (entry) => entry[0].transcript).join(' ').trim()
      setPreview(result)
      if (event.results[event.results.length - 1]?.isFinal && result) {
        recognitionRef.current = null
        setListening(false)
        setPreview('')
        onSend(result, true)
      }
    }
    recognition.onerror = (event) => {
      if (recognitionRef.current === recognition && event.error !== 'aborted') setNotice('Couldn’t hear you. Check microphone access or choose an answer.')
    }
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return
      recognitionRef.current = null
      setListening(false)
      setPreview('')
    }
    try {
      recognition.start()
    } catch {
      recognitionRef.current = null
      setNotice('Couldn’t start the microphone.')
    }
  }

  return <div className="voice-choice">
    <button className="secondary-button" type="button" onClick={toggleMic} disabled={disabled} aria-pressed={listening}>
      {listening ? <Square size={15} weight="fill" /> : <Microphone size={17} />}
      {listening ? 'Hang up mic' : 'Speak an answer'}
    </button>
    {(notice || listening) && <span className="composer-note" role="status">{listening ? preview || 'Listening…' : notice}</span>}
  </div>
}
