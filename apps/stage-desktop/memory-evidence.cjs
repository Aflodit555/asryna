const { createHash } = require('node:crypto')
const { eligibleConversationEvidence } = require('./memory-text.mjs')
const { isObservationId, isObservationRef, observationKey, observationLine, observationFirstAt, observationLastAt, validObservation } = require('./observation-contract.mjs')

const messageDigest = message => createHash('sha256').update(JSON.stringify(message)).digest('hex')

function readConversationSessions(data) {
  const { sessions } = JSON.parse(data['aisling.conversations.v1'] || '{"sessions":[]}')
  if (!Array.isArray(sessions)) throw new Error('conversation-invalid')
  return sessions
}

function observationRecords(data) {
  try {
    const rows = JSON.parse(data[observationKey] || '[]')
    return Array.isArray(rows) ? rows.filter(validObservation) : []
  } catch { return [] }
}

function observationRef(record) {
  return { sessionId: record.id, messageIndex: 0, digest: record.compacted ? record.rawDigest : messageDigest(record) }
}

function compactObservationRow(row, citedIndices = []) {
  if (row.compacted) return row
  const rawDigest = messageDigest(row)
  const citedLines = {}
  for (const pos of new Set(citedIndices.filter(index => Number.isInteger(index) && index > 0 && index <= 25))) {
    const line = observationLine(row, pos)
    if (line?.text) citedLines[String(pos)] = line.text
  }
  const summary = (row.states.at(-1)?.value.split('\n')[0] || row.title || row.app).slice(0, 80).trim()
  return {
    compacted: true,
    kind: row.kind,
    id: row.id,
    grant: row.grant,
    scope: row.scope,
    app: row.app,
    title: row.title,
    ...(row.field && { field: row.field }),
    ...(row.endedBy && { endedBy: row.endedBy }),
    observedFrom: observationFirstAt(row),
    observedThrough: observationLastAt(row),
    rawDigest,
    summary,
    citedLines,
    // Older operations may cite the whole observation rather than individual lines.
    ...(citedIndices.includes(0) && { wholeEvidence: row.states.map(state => state.value).join('\n') }),
  }
}

function sourceMessageLookup(data, { physical = false } = {}) {
  const sessions = new Map()
  for (const session of readConversationSessions(data))
    sessions.set(session.id, sessions.has(session.id) ? null : session)
  const records = new Map()
  for (const row of observationRecords(data))
    records.set(row.id, records.has(row.id) ? null : { row, digest: undefined })

  return ref => {
    if (!ref) return
    if (isObservationId(ref.sessionId)) {
      if (!isObservationRef(ref)) return
      const entry = records.get(ref.sessionId)
      if (!entry) return
      const observation = entry.row
      const expectedDigest = observation.compacted ? observation.rawDigest : (entry.digest ??= messageDigest(observation))
      if (expectedDigest !== ref.digest) return
      const observedFrom = observationFirstAt(observation)
      const observedThrough = observationLastAt(observation)
      if (ref.messageIndex === 0) {
        const content = observation.compacted ? observation.wholeEvidence ?? observation.summary : observation.states.map(state => state.value).join('\n')
        return { kind: 'observation', observation, content, observedAt: observedFrom, lastObservedAt: observedThrough, createdAt: observedThrough }
      }
      const line = observationLine(observation, ref.messageIndex)
      if (line) {
        const sample = !observation.compacted ? observation.states[line.sampleIndex] : undefined
        const firstAt = sample?.firstAt ?? observedFrom
        const lastAt = sample?.lastAt ?? observedThrough
        return { kind: 'observation', observation, sampleIndex: line.sampleIndex, lineIndex: line.lineIndex, content: line.text,
          observedAt: firstAt, lastObservedAt: lastAt, createdAt: lastAt }
      }
      return
    }
    const messages = sessions.get(ref.sessionId)?.messages
    const message = Array.isArray(messages) ? messages[ref.messageIndex] : undefined
    if ((physical ? message && ['user', 'assistant'].includes(message.role) && typeof message.content === 'string'
      : eligibleConversationEvidence(message))
      && messageDigest(message) === ref.digest) return message
  }
}

const sourceLookup = data => {
  const lookup = sourceMessageLookup(data)
  return ref => !!lookup(ref)
}

function currentSources(refs, data) {
  return Array.isArray(refs) && refs.length > 0 && refs.every(sourceLookup(data))
}

module.exports = { messageDigest, readConversationSessions, sourceMessageLookup, sourceLookup, currentSources, observationRecords, observationRef, compactObservationRow }
