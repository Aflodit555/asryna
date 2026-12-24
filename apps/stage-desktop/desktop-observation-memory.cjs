const { randomUUID } = require('node:crypto')
const { hash } = require('./memory-database/erasure.cjs')
const {
  observationField, observationText, observationGapMs,
  normalizeMediaApp, mediaObservationParts, mediaObservationValue,
  isTransientObservationSurface,
} = require('./observation-contract.mjs')

const normalized = value => value.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/gu, '#clock')
const INITIAL_WINDOW_FLUSH_MS = 8_000
const SAME_WINDOW_FLUSH_MS = 180_000
const MEDIA_MIN_PLAY_MS = 15_000
const MEDIA_MIN_SAMPLES = 3
const MEDIA_PAUSE_TOLERANCE_MS = 12_000
const MEDIA_IDLE_LIMIT_SECONDS = 900

function selectPlayingMedia(media, mediaUnavailable) {
  if (mediaUnavailable || !Array.isArray(media) || !media.length) return { track: undefined, reason: mediaUnavailable ? 'unavailable' : 'empty' }
  const unique = new Map()
  for (const item of media) {
    const appName = normalizeMediaApp(item?.app)
    const rawTitle = typeof item?.title === 'string' ? item.title.trim() : ''
    if (!appName || appName.length > 100 || !rawTitle || rawTitle.length > 200) return { track: undefined, reason: 'filtered' }
    const safeApp = observationField(appName, 100)
    const safeTitle = observationField(rawTitle, 200)
    if (!safeApp || !safeTitle || isTransientObservationSurface({ title: rawTitle, text: item.artist }, { interactive: true })) return { track: undefined, reason: 'filtered' }
    const rawArtist = typeof item?.artist === 'string' ? item.artist.trim() : ''
    if (rawArtist.length > 120) return { track: undefined, reason: 'filtered' }
    const safeArtist = rawArtist ? observationField(rawArtist, 120) : ''
    if (rawArtist && !safeArtist) return { track: undefined, reason: 'filtered' }
    const value = mediaObservationValue(safeApp, safeTitle, safeArtist)
    if (!value) return { track: undefined, reason: 'filtered' }
    const scope = hash(mediaObservationParts(safeApp, safeTitle, safeArtist))
    unique.set(scope, { app: safeApp, title: safeTitle, artist: safeArtist, value, scope })
  }
  if (unique.size !== 1) return { track: undefined, reason: 'ambiguous' }
  return { track: unique.values().next().value, reason: 'usable' }
}

function compactDwellStates(states) {
  if (states.length <= 4) return
  // Keep the newest reading and the three longest-dwelled prior states. Ties evict the oldest.
  let shortest = 0
  for (let i = 1; i < states.length - 1; i++) {
    if (states[i].lastAt - states[i].firstAt < states[shortest].lastAt - states[shortest].firstAt) shortest = i
  }
  states.splice(shortest, 1)
}

/** Main-only short window and SMTC playback collector. The native binding owns window and session identity. */
function createObservationCollector(now = Date.now, diagnostic, isSelfMirror) {
  let track
  let mediaTrack

  function finish(endedBy) {
    if (!track || track.emitted) return
    if (!track.lastEmitAt && track.states.length < 2 && track.last.lastAt - track.last.firstAt < INITIAL_WINDOW_FLUSH_MS) return
    const { scope, grant, app, title, states } = track
    return { kind: 'foreground-window', id: 'desktop-observation-' + randomUUID(), grant, scope, app, title, states, ...(endedBy && { endedBy }) }
  }

  function finishMedia(endedBy) {
    if (!mediaTrack) return
    if (mediaTrack.emitted) {
      if (!mediaTrack.emittedId) return
      return { updateMediaId: mediaTrack.emittedId, grant: mediaTrack.grant,
        lastAt: mediaTrack.lastPlayingAt, lastSequence: mediaTrack.lastSequence, count: mediaTrack.count,
        activeMs: mediaTrack.activeMs, ...(endedBy && { endedBy }) }
    }
    if (mediaTrack.count < MEDIA_MIN_SAMPLES || mediaTrack.activeMs < MEDIA_MIN_PLAY_MS) {
      diagnostic?.('media', 'transient-skip')
      return
    }
    const { scope, grant, app, title, value, firstAt, lastPlayingAt, firstSequence, lastSequence, count } = mediaTrack
    const id = 'desktop-observation-' + randomUUID()
    mediaTrack.emitted = true
    mediaTrack.emittedId = id
    mediaTrack.lastProgressAt = lastPlayingAt
    return {
      kind: 'media-playback',
      ...(mediaTrack.sameArtistSequence && { sameArtistSequence: true }),
      id,
      grant,
      scope,
      app,
      title,
      ...(endedBy && { endedBy }),
      states: [{ value, firstAt, lastAt: lastPlayingAt, firstSequence, lastSequence, count, activeMs: mediaTrack.activeMs }],
    }
  }

  return {
    interrupt() { track = undefined; mediaTrack = undefined },
    freezeMedia(id) { if (mediaTrack?.emittedId === id) mediaTrack.emittedId = undefined },
    observe(sample, grant) {
      const at = sample?.capturedAt, seq = sample?.sequence
      const grantKey = grant?.version === 2 ? hash([grant.version, grant.recipient, grant.id]) : undefined
      const closePrior = boundary => {
        const prior = grantKey && track?.grant === grantKey ? finish(boundary) : undefined
        track = undefined
        return prior
      }
      if (grant?.version !== 2 || !sample?.sourceStamp || !sample.geometry || sample.background
        || !Number.isSafeInteger(seq) || seq <= 0 || !Number.isSafeInteger(at) || at <= 0
        || at > now() || now() - at > observationGapMs) {
        if (grant?.version === 2) diagnostic?.('text', 'source-unavailable')
        return closePrior('sampling-gap')
      }
      const { app, title, text } = sample.focus
      if (!app || app.length > 100 || !title || title.length > 200) {
        diagnostic?.('text', 'identity-or-idle'); return closePrior('sampling-gap')
      }
      if (isSelfMirror?.({ app, title, text })) {
        diagnostic?.('text', 'filtered')
        return closePrior('window-changed')
      }
      const safeApp = observationField(app, 100), safeTitle = observationField(title, 200)
      if (!safeApp || !safeTitle || (sample.idleSeconds ?? 0) >= 60) {
        diagnostic?.('text', 'identity-or-idle'); return closePrior('sampling-gap')
      }
      const value = observationText(text)
      if (value === undefined) {
        diagnostic?.('text', typeof text === 'string' && text.trim() ? 'filtered' : 'empty')
        return closePrior('sampling-gap')
      }
      if (isTransientObservationSurface({ app: safeApp, title: safeTitle, text })) {
        diagnostic?.('text', 'filtered')
        return closePrior('window-changed')
      }
      diagnostic?.('text', 'usable')
      const scope = hash([sample.sourceStamp, safeApp, safeTitle])
      if (track?.scope === scope && (seq <= track.last.lastSequence || at <= track.last.lastAt)) {
        diagnostic?.('aggregation', 'out-of-order')
        return
      }
      const state = { value, firstAt: at, lastAt: at, firstSequence: seq, lastSequence: seq, count: 1 }
      if (!track || track.scope !== scope || track.grant !== grantKey
        || seq !== track.last.lastSequence + 1 || at - track.last.lastAt > observationGapMs) {
        const boundary = track?.scope === scope ? 'sampling-gap' : 'window-changed'
        if (track) diagnostic?.('aggregation', boundary)
        const prior = track?.grant === grantKey ? finish(boundary) : undefined
        track = { scope, grant: grantKey, app: safeApp, title: safeTitle, states: [state], last: state }
        return prior
      }
      if (normalized(track.last.value) === normalized(value)) {
        diagnostic?.('aggregation', 'repeated')
        track.last.lastAt = at
        track.last.lastSequence = seq
        track.last.count++
      } else {
        if (track.emitted) track.emitted = false
        track.states.push(state)
        compactDwellStates(track.states)
        track.last = track.states.at(-1)
      }
      if (track.lastEmitAt) {
        // Already emitted for this window scope: aggregate rolling scroll/danmaku/lyrics changes in memory
        // and only emit again on a dwell heartbeat (or on window-changed / sampling-gap).
        if (track.emitted || at - track.lastEmitAt < SAME_WINDOW_FLUSH_MS) return
      } else if (track.states.length < 4 && at - track.states[0].firstAt < INITIAL_WINDOW_FLUSH_MS) {
        return
      }
      const output = finish()
      if (output) {
        track.last = { ...state }
        track.states = [track.last]
        track.emitted = true
        track.lastEmitAt = at
      }
      return output
    },
    observeMedia(sample, grant) {
      const at = sample?.capturedAt, seq = sample?.sequence
      const grantKey = grant?.version === 2 ? hash([grant.version, grant.recipient, grant.id]) : undefined
      const closePriorMedia = boundary => {
        const prior = grantKey && mediaTrack?.grant === grantKey ? finishMedia(boundary) : undefined
        mediaTrack = undefined
        return prior
      }
      if (grant?.version !== 2 || sample?.background
        || !Number.isSafeInteger(seq) || seq <= 0 || !Number.isSafeInteger(at) || at <= 0
        || at > now() || now() - at > observationGapMs) {
        return closePriorMedia('sampling-gap')
      }
      if ((sample.idleSeconds ?? 0) >= MEDIA_IDLE_LIMIT_SECONDS) {
        diagnostic?.('media', 'idle-limit')
        return closePriorMedia('sampling-gap')
      }
      const { track: selected, reason } = selectPlayingMedia(sample.media, sample.mediaUnavailable)
      if (!selected) {
        if (reason === 'ambiguous' || reason === 'filtered') diagnostic?.('media', reason)
        if (mediaTrack && (mediaTrack.grant !== grantKey || at - mediaTrack.lastPlayingAt > MEDIA_PAUSE_TOLERANCE_MS)) {
          return closePriorMedia('sampling-gap')
        }
        return undefined
      }
      if (mediaTrack && mediaTrack.scope === selected.scope && mediaTrack.grant === grantKey) {
        if (seq <= mediaTrack.lastSequence || at < mediaTrack.lastPlayingAt) return undefined
        const delta = at - mediaTrack.lastPlayingAt
        if (delta <= MEDIA_PAUSE_TOLERANCE_MS) {
          if (seq === mediaTrack.lastSequence + 1 && delta <= observationGapMs) mediaTrack.activeMs += delta
          mediaTrack.lastPlayingAt = at
          mediaTrack.lastSequence = seq
          mediaTrack.count++
          if (!mediaTrack.emitted && mediaTrack.count >= MEDIA_MIN_SAMPLES && mediaTrack.activeMs >= MEDIA_MIN_PLAY_MS) {
            return finishMedia()
          }
          if (mediaTrack.emittedId && at - mediaTrack.lastProgressAt >= MEDIA_MIN_PLAY_MS) {
            mediaTrack.lastProgressAt = at
            return finishMedia()
          }
          return undefined
        }
      }
      const adjacent = mediaTrack?.grant === grantKey && seq === mediaTrack.lastSequence + 1
        && at >= mediaTrack.lastPlayingAt && at - mediaTrack.lastPlayingAt <= observationGapMs
      const sameArtistSequence = adjacent && mediaTrack.activeMs >= MEDIA_MIN_PLAY_MS && selected.artist
        && selected.app === mediaTrack.app && selected.artist === mediaTrack.artist && selected.scope !== mediaTrack.scope
      const prior = closePriorMedia(adjacent ? 'window-changed' : 'sampling-gap')
      mediaTrack = {
        ...selected, grant: grantKey, sameArtistSequence,
        firstAt: at, lastPlayingAt: at, firstSequence: seq, lastSequence: seq, count: 1, activeMs: 0, emitted: false,
      }
      return prior
    },
  }
}

module.exports = { createObservationCollector, selectPlayingMedia, INITIAL_WINDOW_FLUSH_MS, SAME_WINDOW_FLUSH_MS, MEDIA_MIN_PLAY_MS, MEDIA_PAUSE_TOLERANCE_MS }

