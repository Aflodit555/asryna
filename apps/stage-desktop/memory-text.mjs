export function safeText(text) {
  return !!text.trim() && text.length <= 3000 && !/^\s*\[image\]\s*$/i.test(text)
    && !/password|api.?key|access.?token|secret|验证码|密码|口令|密钥|令牌|身份证|银行卡|\bsk-[\w-]{8,}|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\d{7,}|[A-Za-z0-9_+/=-]{32,}/i.test(text)
}

export function eligibleConversationEvidence(message) {
  return !!message && ['user', 'assistant'].includes(message.role) && typeof message.content === 'string'
    && !message.environmentRequested && !message.activityDerived && !message.noteDerived && !message.visualDerived
    && !message.observationMemoryDerived && !message.toolDerived && !message.autonomousContext
    && !message.toolCalls?.length && !message.toolCallId && safeText(message.content)
}

export function terms(text) {
  const result = []
  for (const run of text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? []) {
    if (/^[a-z0-9]/.test(run)) { result.push(run); continue }
    const chars = [...run]
    for (let i = 0; i < chars.length; i++) {
      result.push(chars[i])
      if (i + 1 < chars.length) result.push(chars[i] + chars[i + 1])
    }
  }
  return result
}

// A shared player, UI label or time marker cannot ground a topical observation link.
const containerWords = new Set('playing playback track song album playlist video media player window viewer comment comments danmaku chat page chrome browser music app exe google microsoft home section display desktop screen the and for from with this that'.split(' '))
const containerLabels = /评论区|播放器|查看器|正在播放|播放列表|播放|歌单|歌曲|曲目|视频|媒体|窗口|评论|弹幕|页面|前台|后台|首页|推荐/gu
export function observationAnchorTerms(text, apps) {
  const appTerms = new Set(apps.flatMap(terms))
  const plain = text.normalize('NFKC').toLowerCase().replace(containerLabels, ' ')
  return terms(plain).filter(word => word.length >= 2 && !/^\d+$/u.test(word)
    && !appTerms.has(word) && !containerWords.has(word))
}

const singleStopChars = new Set(
  ('我你他她它咱们的了在现还正以前后来吗呢有是否学练这那为什么怎样个事最近又和与把被让给对从到之于也都很就而但可会能要去来过着吧啊哦呀嘛'
    + '一二三四五六七八九十百千万几谁哪没别不要想说看听做用买玩写找问叫回出进起上下里外中多少大小新旧高低长短快慢真假人家们自己些点次年月日时间今明昨早晚午好坏吃喝').split(''),
)

/** Bounded BM25 over authoritative heads; a missed term is never proof of novelty. */
export function rankNoteHeads(query, heads) {
  if (!heads.length) return []
  const all = [...new Set(terms(query))]
  const multi = all.filter(token => token.length > 1)
  const singleContent = all.filter(token => token.length === 1 && /\p{Script=Han}/u.test(token) && !singleStopChars.has(token))
  const words = multi.length || singleContent.length ? [...multi, ...singleContent] : all
  if (!words.length) return []
  const docs = heads.map(head => {
    const tokens = terms([head.note.content, head.note.subject, ...(head.note.tags ?? [])].join(' '))
    const tf = new Map()
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1)
    return { head, tf, length: tokens.length }
  })
  const average = docs.reduce((n, d) => n + d.length, 0) / (docs.length || 1)
  const df = new Map(words.map(t => [t, docs.filter(d => d.tf.has(t)).length]))
  const singleMaxDf = Math.max(2, Math.floor(docs.length * 0.15))
  const weighted = words
    .filter(t => (df.get(t) ?? 0) > 0 && (t.length > 1 || !multi.length || (df.get(t) ?? 0) <= singleMaxDf))
    .map(t => ({ t, weight: t.length > 1 ? 1 : (multi.length ? 0.25 : 1) }))
  if (!weighted.length) return []
  return docs.map(d => ({
    ...d,
    score: weighted.reduce((n, { t, weight }) => {
      const tf = d.tf.get(t) ?? 0
      return n + (tf ? weight * Math.log(1 + (docs.length - df.get(t) + .5) / (df.get(t) + .5)) * tf * 2.2 / (tf + 1.2 * (.25 + .75 * d.length / (average || 1))) : 0)
    }, 0),
  })).filter(d => d.score > 0).sort((a, b) => b.score - a.score || a.head.note.id.localeCompare(b.head.note.id)).slice(0, 5).map(d => d.head)
}
