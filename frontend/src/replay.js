// The recording sets the length of each connected call. Older transcripts lack
// per-turn timestamps, so pace the words across the recorded call duration.
export function replaySearch(job, conversation, durations, publish, onFinish) {
  const callIndex = conversation.findIndex((turn) => turn.phase === 'calls' || turn.phase === 'results')
  const resultIndex = conversation.findIndex((turn) => turn.phase === 'results')
  const intro = callIndex === -1 ? conversation : conversation.slice(0, callIndex)
  const during = callIndex === -1 ? [] : conversation.slice(callIndex, resultIndex === -1 ? undefined : resultIndex)
  const dialAt = Math.min(4200, intro.length * 450) + 350
  const lanes = job.calls.map((call, index) => {
    const start = dialAt + 260 * index
    const ring = start + 900
    const connect = ring + 1500
    const talk = connect + 650
    const turns = call.transcript || []
    const wordEnds = turns.map(({ text }) => Array.from(text.matchAll(/\S+/gu), (word) => word.index + word[0].length))
    const recorded = durations.get(call.id)
    const duration = recorded ? recorded * 1000 : Math.max(2, turns.length) * 590
    const weights = turns.map((turn) => Math.max(8, turn.text.length))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    let consumed = 0
    const turnStarts = weights.map((weight) => {
      const offset = duration * consumed / total
      consumed += weight
      return offset
    })
    const answered = turns.length > 0 || Boolean(recorded)
    const end = answered ? talk + duration : ring + 4500
    return { call, start, ring, connect, talk, turns, wordEnds, turnStarts, duration, end, answered }
  })
  const callsEnd = Math.max(dialAt, ...lanes.map(({ end }) => end))
  const hadCallback = job.call_status === 'completed' || job.call_status === 'simulated'
  const callbackDuration = durations.get(job.callback_recording_id)
  const finish = callsEnd + (callbackDuration ? callbackDuration * 1000 : hadCallback ? 1100 : 440)
  const started = performance.now()
  let timer

  function update() {
    const elapsed = performance.now() - started
    if (elapsed >= finish) {
      publish(null)
      onFinish?.()
      return
    }
    const calls = lanes.map(({ call, start, ring, connect, talk, turns, wordEnds, turnStarts, duration, end, answered }) => {
      if (elapsed >= end) return call
      const connected = answered && elapsed >= connect
      const speakingFor = elapsed - talk
      const transcript = connected ? turns.slice(0, turnStarts.filter((offset) => speakingFor >= offset).length) : []
      if (transcript.length) {
        const index = transcript.length - 1
        const line = transcript[index]
        const ends = wordEnds[index]
        const startTime = turnStarts[index]
        const endTime = turnStarts[index + 1] ?? duration
        const wordCount = Math.min(ends.length, 1 + Math.floor((speakingFor - startTime) * ends.length / (endTime - startTime)))
        transcript[index] = { ...line, text: line.text.slice(0, ends[wordCount - 1]) }
      }
      return {
        ...call, status: elapsed < start ? 'queued' : connected ? 'connected' : elapsed < ring ? 'calling' : 'ringing',
        transcript_hidden: call.status === 'timed_out',
        transcript,
        has_recording: false, summary: null, offer: null, vendor_quote: null, stock_result: null, transcript_updated_at: null,
      }
    })
    const shown = elapsed < dialAt
      ? intro.slice(0, Math.ceil(elapsed / Math.max(1, dialAt / intro.length)))
      : [...intro, ...during.slice(0, Math.ceil((elapsed - dialAt) * during.length / Math.max(1, callsEnd - dialAt)))]
    publish({
      turns: shown,
      job: { ...job, status: 'running', stop_requested: false, winner: null, calls, callback_recording_id: null,
        call_status: hadCallback && elapsed >= callsEnd ? 'calling' : 'not_requested' },
    })
    timer = setTimeout(update, 100)
  }

  update()
  return () => clearTimeout(timer)
}
