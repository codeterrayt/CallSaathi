import React, { useId, useRef } from 'react'
import { ArrowUpRight, CaretRight, Key, X } from '@phosphor-icons/react'

const SETUP_REFERRAL = 'utm_source=callsaathi&utm_medium=app&utm_campaign=api_key_setup'
const KEY_SETUP_LINKS = {
  demo: `https://youtu.be/eII0fnSfVoU?${SETUP_REFERRAL}&utm_content=youtube_demo`,
  github: `https://github.com/codeterrayt/CallSaathi?${SETUP_REFERRAL}&utm_content=github_setup#optional-local-configuration`,
}

export function KeySetup() {
  const dialog = useRef(null)
  const id = useId()

  return <>
    <button id="wispr-note" type="button" className="key-setup-trigger"
      aria-haspopup="dialog" aria-controls={id} onClick={() => dialog.current?.showModal()}>
      <Key size={21} weight="duotone" aria-hidden="true" />
      <span><strong>API keys not set</strong><small>Set up API keys to start a live request.</small></span>
      <CaretRight size={18} aria-hidden="true" />
    </button>

    <dialog ref={dialog} id={id} className="history-picker key-setup-dialog"
      aria-labelledby={`${id}-heading`} aria-describedby={`${id}-intro`}>
      <header className="history-header">
        <h2 id={`${id}-heading`}>Set up API keys</h2>
        <button type="button" className="history-trigger" aria-label="Close API key setup"
          onClick={() => dialog.current?.close()} autoFocus><X size={19} /></button>
      </header>
      <div className="key-setup-content">
        <p id={`${id}-intro`}>Copy <code>.env.example</code> to <code>.env</code> on your machine. Set the keys for the features you want and follow the GitHub instructions to start the configured app.</p>
        <dl className="key-setup-list">
          <div><dt><code>OPENAI_API_KEY</code></dt><dd>Required for AI requests and follow-up questions.</dd></div>
          <div><dt><code>SARVAM_VOICE_API_KEY</code></dt><dd>Required for live calls and callbacks. The GitHub guide covers the agent and phone setup.</dd></div>
          <div><dt><code>SARVAM_TOOL_SECRET</code> and <code>SARVAM_WEBHOOK_SECRET</code></dt><dd>Generate these to authenticate live call updates and results.</dd></div>
          <div><dt><code>SARVAM_API_KEY</code></dt><dd>Optional. Enables Sarvam text-to-speech.</dd></div>
          <div><dt><code>SERPAPI_API_KEY</code></dt><dd>Optional. Adds business listings from SerpApi.</dd></div>
          <div><dt><code>GOOGLE_PLACES_API_KEY</code></dt><dd>Optional. Uses Google Places for pharmacy discovery.</dd></div>
        </dl>
      </div>
      <footer className="history-footer key-setup-links">
        <a href={KEY_SETUP_LINKS.demo} target="_blank" rel="noopener">Watch the YouTube demo <ArrowUpRight size={15} aria-hidden="true" /></a>
        <a href={KEY_SETUP_LINKS.github} target="_blank" rel="noopener">View GitHub setup <ArrowUpRight size={15} aria-hidden="true" /></a>
      </footer>
    </dialog>
  </>
}
