import React, { useEffect, useState } from 'react'
import { Waveform } from '@phosphor-icons/react'

const DESCRIPTIONS = {
  pharmacy: 'Find your medicine and hear which pharmacy has it.',
  general: 'Get quotes from nearby businesses by asking out loud.',
}

function Rewrite({ text, animate }) {
  const [length, setLength] = useState(animate ? 0 : text.length)

  useEffect(() => {
    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLength(text.length)
      return
    }
    const start = performance.now()
    let frame
    function draw(now) {
      const progress = Math.min(1, (now - start) / 340)
      setLength(Math.ceil(text.length * progress))
      if (progress < 1) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [animate, text])

  return <p className="mode-copy">
    <span className="sr-only">{text}</span>
    <span aria-hidden="true">{text.slice(0, length)}{length < text.length && <i className="typing-cursor" />}</span>
  </p>
}

function ModeArtwork({ kind }) {
  return <svg className="mode-artwork" viewBox="0 0 236 154" aria-hidden="true" focusable="false">
    <path className="scene-guide" d="M10 126h217M19 44h198m-175 0v82m153-82v82M19 84h198" />
    <circle className="scene-halo" cx="122" cy="77" r="52" />
    {kind === 'pharmacy' ? <g className="scene-art">
      <path className="scene-paper" d="M63 54h91v69H63z" />
      <path className="scene-ink" d="M62 55h93M69 55V42h80v13M105 122V91h24v31M74 73h20v18H74z" />
      <path className="scene-accent" d="M103 49h14m-7-7v14" />
      <path className="scene-paper" d="M57 58h104l-8 13a9 9 0 0 1-14 2 10 10 0 0 1-15 0 10 10 0 0 1-15 0 10 10 0 0 1-15 0 10 10 0 0 1-15 0 9 9 0 0 1-14-2z" />
      <g transform="rotate(-32 160 106)">
        <rect className="scene-badge" x="136" y="95" width="52" height="23" rx="11.5" />
        <path className="scene-accent" d="M162 96v21" />
      </g>
      <path className="scene-accent" d="M27 84h8l4-7 6 16 6-13 4 4" />
    </g> : <g className="scene-art">
      <path className="scene-paper" d="M57 68h81v55H57z" />
      <path className="scene-paper" d="M51 68l9-20h73l10 20z" />
      <path className="scene-ink" d="M60 48h73M57 81h81M73 91h19v17H73zm31 32V91h20v32M77 49l-4 18m23-18v18m19-18 4 18" />
      <path className="scene-badge" d="M123 36h52a9 9 0 0 1 9 9v35a9 9 0 0 1-9 9h-27l-13 10V89h-12a9 9 0 0 1-9-9V45a9 9 0 0 1 9-9z" />
      <path className="scene-accent" d="M129 54h40m-40 10h34m-34 10h19m7 0 4 4 8-9M192 89h6l4-7 6 16 5-13 4 4h7" />
    </g>}
  </svg>
}

export function ModeHero({ kind, compact, animate }) {
  return <header className={`agent-hero mode-hero${compact ? ' mode-hero-compact' : ''}`}>
    <div className="mode-headline">
      <div className="agent-brand-mark"><Waveform size={23} weight="bold" aria-hidden="true" /></div>
      <h1>CallSaathi<span>.</span></h1>
      {!compact && <Rewrite key={kind} text={DESCRIPTIONS[kind]} animate={animate} />}
    </div>
    {!compact && <ModeArtwork key={kind} kind={kind} />}
  </header>
}
