import { cropBounds, mediaConflict, queueCounts } from './video-helpers.mjs'

const bridge = window.funvideo
const byId = id => document.getElementById(id)
const previewOperations = new Set(['trim', 'crop', 'cover', 'audio'])
let selected
let onlyFailed = false
let retryJobs = []
let frameTime = 0
const jobs = []
const THEME_KEY = 'funvideo.theme'
const elements = {
  add: document.querySelector('#add-files'),
  start: document.querySelector('#start'),
  cancel: document.querySelector('#cancel'),
  output: document.querySelector('#choose-output'),
  outputLabel: document.querySelector('#output-label'),
  settings: document.querySelector('#settings-dialog'),
  settingsButton: document.querySelector('#open-settings'),
  resetOutput: document.querySelector('#reset-output'),
  batchFolder: document.querySelector('#open-batch-folder'),
  clear: document.querySelector('#clear-done'),
  clearAll: document.querySelector('#clear-all'),
  dropOverlay: document.querySelector('#drop-overlay'),
  list: document.querySelector('#job-list'),
  empty: document.querySelector('#empty-state'),
  count: document.querySelector('#file-count'),
  summary: document.querySelector('#queue-summary'),
  notice: document.querySelector('#notice'),
  options: document.querySelector('#options'),
  operation: document.querySelector('#operation'),
  themeToggle: document.querySelector('#theme-toggle'),
}
let operation = 'compress'
let outputDir = ''
let lastBatchDir = ''
let running = false
let stopRequested = false
let watermarkPath = ''
let musicPath = ''
const jobNodes = new WeakMap()

const systemDarkQuery = window.matchMedia?.('(prefers-color-scheme: dark)')

function readSavedTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system'
  } catch {
    return 'system'
  }
}

let themeMode = readSavedTheme()

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#icon-${name}`)
  svg.append(use)
  svg.setAttribute('aria-hidden', 'true')
  return svg
}

function resolvedDark(mode = themeMode) {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  return window.utools?.isDarkColors?.() ?? Boolean(systemDarkQuery?.matches)
}

function syncThemeSurface(instant = false) {
  const root = document.documentElement
  if (instant) root.classList.add('theme-switching')
  if (themeMode === 'light' || themeMode === 'dark') {
    root.dataset.theme = themeMode
  } else if (typeof window.utools?.isDarkColors === 'function') {
    root.dataset.theme = window.utools.isDarkColors() ? 'dark' : 'light'
  } else {
    delete root.dataset.theme
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]')
  if (metaTheme) metaTheme.setAttribute('content', resolvedDark() ? '#101513' : '#f3f5f4')
  if (instant) {
    void root.offsetWidth
    root.classList.remove('theme-switching')
  }
}

function applyTheme(mode, { persist = true, instant = false } = {}) {
  themeMode = mode
  syncThemeSurface(instant)
  if (persist) {
    try { localStorage.setItem(THEME_KEY, mode) } catch { /* ignore storage errors */ }
  }
  const toggle = elements.themeToggle
  if (!toggle) return
  const labels = { system: '跟随系统', light: '浅色主题', dark: '深色主题' }
  const icons = { system: 'monitor', light: 'sun', dark: 'moon' }
  const title = `切换外观（当前：${labels[mode]}）`
  toggle.title = title
  toggle.setAttribute('aria-label', title)
  toggle.replaceChildren(icon(icons[mode]))
}

function cycleTheme() {
  const isSystemDark = resolvedDark('system')
  if (themeMode === 'system') applyTheme(isSystemDark ? 'light' : 'dark', { instant: true })
  else if ((themeMode === 'dark' && !isSystemDark) || (themeMode === 'light' && isSystemDark)) applyTheme(themeMode === 'dark' ? 'light' : 'dark', { instant: true })
  else applyTheme('system', { instant: true })
}

function button(iconName, action, title) {
  const control = document.createElement('button')
  control.type = 'button'
  control.className = 'row-action'
  control.title = title
  control.setAttribute('aria-label', title)
  control.append(icon(iconName))
  control.addEventListener('click', action)
  return control
}

function message(text, error = false) {
  elements.notice.textContent = text
  elements.notice.classList.toggle('error', error)
}

function formatBytes(size) {
  return size >= 1024 ** 3 ? `${(size / 1024 ** 3).toFixed(1)} GB` : size >= 1024 ** 2 ? `${(size / 1024 ** 2).toFixed(1)} MB` : `${Math.round(size / 1024)} KB`
}

function extBadgeOf(name) {
  const match = String(name || '').match(/\.([a-z0-9]{2,5})$/i)
  return match ? match[1].toUpperCase() : 'VIDEO'
}

function render() {
  const counts = queueCounts(jobs)
  if (!counts.failed) onlyFailed = false
  const visible = onlyFailed ? jobs.filter(job => job.status === 'failed') : jobs
  if (!visible.includes(selected)) selectJob(visible[0])
  elements.list.replaceChildren()
  let options
  try { options = readOptions() } catch { /* 输入中，处理前再次校验 */ }
  for (const job of visible) {
    const row = document.createElement('li')
    row.className = `job status-${job.status}`
    const marker = document.createElement('div')
    marker.className = 'job-marker'
    marker.append(icon(job.status === 'done' ? 'check' : 'film'))
    const body = document.createElement('button')
    body.className = 'job-body'
    body.type = 'button'
    body.disabled = running
    body.setAttribute('aria-pressed', String(job === selected))
    body.addEventListener('click', () => { selectJob(job); render() })
    const name = document.createElement('strong')
    name.textContent = job.name
    name.title = job.path
    const metaRow = document.createElement('div')
    metaRow.className = 'job-meta-row'
    const ext = document.createElement('span')
    ext.className = 'job-ext'
    ext.textContent = extBadgeOf(job.name)
    const detail = document.createElement('small')
    const labels = { queued: '等待处理', running: `${job.progress}%`, done: '已完成', failed: '处理失败', canceled: '已取消' }
    detail.textContent = `${formatBytes(job.size)} · ${labels[job.status]}${job.error ? ` · ${job.error}` : ''}`
    const conflict = options && job.status === 'queued' && mediaConflict(job.info, operation, options)
    if (conflict) {
      detail.textContent = conflict
      detail.className = 'conflict'
    } else if (job.probeError && job.status === 'queued') detail.textContent += ' · 未能检查'
    else if (job.info?.width && job.status === 'queued') detail.textContent += ` · ${job.info.width}×${job.info.height}`
    detail.title = conflict || job.error || job.path
    metaRow.append(ext, detail)
    body.append(name, metaRow)
    if (job.status === 'running') {
      const track = document.createElement('div')
      track.className = 'progress-track'
      track.setAttribute('role', 'progressbar')
      track.setAttribute('aria-label', job.name)
      track.setAttribute('aria-valuenow', String(job.progress))
      const fill = document.createElement('div')
      fill.className = 'progress-fill'
      fill.style.width = `${job.progress}%`
      track.append(fill)
      body.append(track)
      jobNodes.set(job, { detail, track, fill })
    } else {
      jobNodes.delete(job)
    }
    const actions = document.createElement('div')
    actions.className = 'job-actions'
    if (job.status === 'done') actions.append(button('external', () => openOutput(job.output), '打开输出文件'))
    if (!running && (job.status === 'failed' || job.status === 'canceled')) actions.append(button('refresh', () => askRetry([job]), '重试此项'))
    if (!running && job.status !== 'running') actions.append(button('close', () => { if (running) return; jobs.splice(jobs.indexOf(job), 1); render() }, '从队列移除'))
    row.append(marker, body, actions)
    elements.list.append(row)
  }
  const { done, queued, canceled, failed, running: active } = counts
  elements.count.textContent = String(jobs.length)
  elements.empty.hidden = jobs.length > 0
  elements.summary.textContent = jobs.length
    ? `${active} 处理中 · ${queued} 待处理 · ${canceled} 已取消 · ${failed} 失败 · ${done} 已完成`
    : '等待添加视频'
  byId('retry-canceled').hidden = !canceled || onlyFailed
  byId('retry-canceled').textContent = `重试已取消 ${canceled} 项`
  byId('retry-failed').hidden = !failed
  byId('retry-failed').textContent = `重试失败 ${failed} 项`
  byId('only-failed').hidden = !failed
  byId('only-failed').textContent = onlyFailed ? '查看全部' : '只看失败'
  byId('only-failed').setAttribute('aria-pressed', String(onlyFailed))
  byId('toggle-queue').hidden = !jobs.length
  byId('start-label').textContent = onlyFailed ? '仅显示失败' : queued ? `${canceled || failed || done ? '继续剩余' : '开始处理'} ${queued} 项` : '开始处理'
  elements.start.disabled = running || !bridge || !queued || onlyFailed
  elements.start.hidden = running
  elements.clear.hidden = !done || onlyFailed
  elements.clear.disabled = running
  renderInspection()
  if (elements.clearAll) {
    elements.clearAll.hidden = !jobs.length || onlyFailed
    elements.clearAll.disabled = running
  }
}

function updateJobProgress(job, rawPercent) {
  const next = Math.max(0, Math.min(100, Math.round(rawPercent || 0)))
  if (next === job.progress) return
  job.progress = next
  const nodes = jobNodes.get(job)
  if (!nodes) return
  nodes.detail.textContent = `${formatBytes(job.size)} · ${next}%`
  nodes.track.setAttribute('aria-valuenow', String(next))
  nodes.fill.style.width = `${next}%`
}

function addFiles(files) {
  if (running) { message('正在处理视频，请等待完成后再添加', true); return }
  if (!files.length) return
  onlyFailed = false
  let added = 0
  let skipped = 0
  for (const file of files) {
    if (jobs.some(job => job.path === file.path)) { skipped++; continue }
    jobs.push({ ...file, status: 'queued', progress: 0, output: '', error: '' })
    added++
  }
  render()
  if (added) {
    message(skipped ? `已添加 ${added} 个视频（跳过 ${skipped} 个重复）` : `已添加 ${added} 个视频`)
  } else {
    message('这些视频已在队列中')
  }
}

async function openOutput(file) {
  try {
    const error = await bridge.openOutput(file)
    if (error) message(error, true)
  } catch (error) {
    message(error.message, true)
  }
}

function parseInputNumber(selector) {
  const raw = document.querySelector(selector).value.trim()
  return raw === '' ? Number.NaN : Number(raw)
}

function readOptions() {
  switch (operation) {
    case 'compress': return { quality: document.querySelector('#quality').value }
    case 'trim': {
      const start = parseInputNumber('#trim-start')
      const endText = document.querySelector('#trim-end').value.trim()
      const end = endText === '' ? null : Number(endText)
      if (!Number.isFinite(start) || start < 0 || start > 86400 || (end !== null && (!Number.isFinite(end) || end <= start || end > 86400))) throw new Error('请检查裁剪时间（0 至 86400 秒）')
      return { start, end: endText }
    }
    case 'resize': {
      const width = parseInputNumber('#width')
      if (!Number.isInteger(width) || width < 160 || width > 7680 || width % 2) throw new Error('宽度必须是 160 至 7680 的偶数')
      return { width }
    }
    case 'convert': return { format: document.querySelector('#format').value }
    case 'animate': {
      const duration = parseInputNumber('#gif-duration')
      const width = parseInputNumber('#gif-width')
      const fps = parseInputNumber('#gif-fps')
      if (!Number.isFinite(duration) || duration < 1 || duration > 30) throw new Error('动图时长须在 1 至 30 秒之间')
      return { duration, width, fps }
    }
    case 'transform': return { direction: document.querySelector('#direction').value }
    case 'audio': {
      const mode = document.querySelector('#audio-mode').value
      const level = parseInputNumber('#audio-level')
      if (mode === 'gain' && (!Number.isFinite(level) || level < 0.25 || level > 4)) throw new Error('音量倍数须在 0.25 至 4 之间')
      if (mode === 'replace' && !musicPath) throw new Error('请先选择背景音乐')
      return { mode, level: mode === 'gain' ? level : undefined, music: mode === 'replace' ? musicPath : undefined }
    }
    case 'crop': {
      const ids = ['#crop-x', '#crop-y', '#crop-width', '#crop-height']
      const [x, y, width, height] = ids.map(parseInputNumber)
      if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 2 || height < 2 || [x, y, width, height].some(value => value % 2)) throw new Error('裁剪坐标与尺寸必须为偶数')
      return { x, y, width, height }
    }
    case 'watermark': {
      if (!watermarkPath) throw new Error('请先选择水印图片')
      const width = parseInputNumber('#watermark-width')
      if (!Number.isInteger(width) || width < 16 || width > 2000) throw new Error('水印宽度必须在 16 至 2000 像素之间')
      return { image: watermarkPath, width, opacity: Number(document.querySelector('#watermark-opacity').value) / 100, position: document.querySelector('#watermark-position').value }
    }
    case 'cover': {
      const time = parseInputNumber('#cover-time')
      if (!Number.isFinite(time) || time < 0 || time > 86400) throw new Error('封面时间必须为 0 至 86400 之间的秒数')
      return { time }
    }
    case 'speed': {
      const rate = parseInputNumber('#speed-rate')
      if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) throw new Error('变速倍数必须在 0.5 至 2 之间')
      return { rate }
    }
    case 'sheet': {
      const interval = parseInputNumber('#sheet-interval')
      if (!Number.isFinite(interval) || interval < 0.1 || interval > 3600) throw new Error('采样间隔须在 0.1 至 3600 秒之间')
      return { grid: Number(document.querySelector('#sheet-grid').value), interval }
    }
    case 'frames': {
      const interval = parseInputNumber('#frame-interval')
      const count = parseInputNumber('#frame-count')
      if (!Number.isFinite(interval) || interval < 0.1 || interval > 3600 || !Number.isInteger(count) || count < 1 || count > 100) {
        throw new Error('抽帧间隔须在 0.1 至 3600 秒之间，数量须为 1 至 100 的整数')
      }
      return { interval, count }
    }
    default: return {}
  }
}

const frame = byId('frame')
const frameWrap = byId('frame-wrap')
const seek = byId('frame-time')
const cropRect = byId('crop-rect')

function selectJob(job) {
  if (selected === job) return
  selected = job
  frame.removeAttribute('src')
  frameTime = 0
}

function sameSizeJobs() {
  const info = selected?.info
  if (!info?.width || !info.height) return []
  return jobs.filter(job => job.status === 'queued' && job.info?.width === info.width && job.info?.height === info.height)
}

function renderInspection() {
  const enabled = selected && previewOperations.has(operation)
  byId('inspection').hidden = !enabled
  byId('single').hidden = !enabled || selected.status !== 'queued'
  byId('same-size').hidden = true
  if (!enabled) return
  byId('selected-name').textContent = selected.name
  const info = selected.info
  const hasSize = info?.width && info?.height
  const canRead = typeof bridge?.inspectVideo === 'function'
  byId('probe').disabled = running || !canRead
  byId('probe-all').disabled = running || !canRead || !jobs.some(job => job.status === 'queued')
  byId('media-meta').textContent = selected.probeError || (info
    ? [hasSize ? `${info.width}×${info.height}` : '未知尺寸', info.duration ? `${info.duration} 秒` : '未知时长',
      info.audio == null ? '音轨未知' : info.audio ? '有音轨' : '无音轨'].join(' · ')
    : '尚未检查，使用手填参数。选择文件名可切换视频。')
  const hasFrame = frame.hasAttribute('src')
  frameWrap.hidden = !hasFrame
  byId('seek').hidden = !hasFrame || !info?.duration || !['trim', 'cover'].includes(operation)
  byId('marks').hidden = byId('seek').hidden
  byId('mark-cover').hidden = operation !== 'cover'
  byId('last-frame').hidden = byId('mark-end').hidden = operation !== 'trim'
  byId('mark-start').hidden = operation !== 'trim' || frameTime === 'end'
  seek.max = Math.min(86400, Math.max(0, (info?.duration || 0) - 0.01))
  seek.value = frameTime === 'end' ? seek.max : frameTime
  byId('frame-label').textContent = frameTime === 'end' ? '片尾' : `${frameTime} 秒`
  const crop = operation === 'crop' && hasFrame && hasSize
  frameWrap.classList.toggle('cropping', Boolean(crop))
  cropRect.hidden = true
  const matches = sameSizeJobs()
  byId('same-size').hidden = operation !== 'crop' || !matches.length
  byId('same-size').textContent = `处理同尺寸 ${matches.length} 项`
  const warning = byId('media-warning')
  try {
    const options = readOptions()
    const conflict = mediaConflict(info, operation, options)
    warning.textContent = conflict
    if (crop && !conflict) {
      const { x, y, width, height } = options
      Object.assign(cropRect.style, {
        left: `${100 * x / info.width}%`, top: `${100 * y / info.height}%`,
        width: `${100 * width / info.width}%`, height: `${100 * height / info.height}%`,
      })
      cropRect.hidden = false
    }
  } catch (error) { warning.textContent = error.message }
}

async function inspectVideos(targets, showFrame, seconds = 0) {
  if (!targets.length || running || !bridge?.inspectVideo) return
  stopRequested = false
  setRunning(true)
  let unavailable = 0
  for (const job of targets) {
    if (stopRequested) break
    message(`正在读取 ${job.name}`)
    try {
      const { frame: image, ...info } = await bridge.inspectVideo(job.path, seconds, showFrame)
      if (stopRequested) break
      job.info = info
      job.probeError = ''
      if (showFrame && image) {
        frame.src = image
        frameTime = seconds
      }
      if (!info.width && !info.duration && info.audio == null) {
        job.probeError = '当前宿主未提供视频信息，请手动设置参数'
        unavailable++
      }
    } catch (error) {
      if (error.message === '任务已取消') stopRequested = true
      if (stopRequested) break
      job.probeError = '无法读取该帧或信息，可换个时间或手填参数'
      unavailable++
    }
  }
  setRunning(false)
  message(stopRequested ? '已停止读取' : unavailable ? `${unavailable} 项信息不完整，可手动输入` : `已检查 ${targets.length} 项`, Boolean(unavailable))
}

byId('first-frame').addEventListener('click', () => inspectVideos([selected], true))
byId('last-frame').addEventListener('click', () => inspectVideos([selected], true, 'end'))
byId('probe').addEventListener('click', () => inspectVideos([selected], true))
byId('probe-all').addEventListener('click', () => inspectVideos(jobs.filter(job => job.status === 'queued'), false))
byId('single').addEventListener('click', () => startBatch([selected]))
byId('same-size').addEventListener('click', () => startBatch(sameSizeJobs()))
seek.addEventListener('input', () => { byId('frame-label').textContent = `${seek.value} 秒` })
seek.addEventListener('change', () => inspectVideos([selected], true, Number(seek.value)))
for (const [button, field] of [['mark-start', 'trim-start'], ['mark-end', 'trim-end'], ['mark-cover', 'cover-time']]) {
  byId(button).addEventListener('click', () => { byId(field).value = frameTime === 'end' ? '' : frameTime; render() })
}

let anchor
function framePoint(event) {
  const rect = frameWrap.getBoundingClientRect()
  return { x: (event.clientX - rect.left) * selected.info.width / rect.width, y: (event.clientY - rect.top) * selected.info.height / rect.height }
}
frameWrap.addEventListener('pointerdown', event => {
  if (running || !frameWrap.classList.contains('cropping') || event.button !== 0) return
  frameWrap.setPointerCapture(event.pointerId)
  anchor = framePoint(event)
})
frameWrap.addEventListener('pointermove', event => {
  if (!anchor || !frameWrap.hasPointerCapture(event.pointerId)) return
  const crop = cropBounds(anchor, framePoint(event), selected.info)
  if (!crop) return
  for (const [field, value] of Object.entries(crop)) byId(`crop-${field}`).value = value
  renderInspection()
})
frameWrap.addEventListener('lostpointercapture', () => { anchor = null; render() })
elements.options.addEventListener('input', () => { if (previewOperations.has(operation)) render() })
elements.options.addEventListener('change', () => { if (previewOperations.has(operation)) render() })

function setRunning(value) {
  running = value
  document.querySelectorAll('[data-lock]').forEach(control => { control.disabled = value })
  elements.options.disabled = value
  elements.cancel.hidden = !value
  elements.cancel.disabled = false
  render()
}

function describeOptions(options) {
  const labels = { quality: '压缩', start: '开始', end: '结束', time: '秒', mode: '音频', width: '宽', height: '高', rate: '倍速', duration: '时长', level: '音量', position: '位置', image: '水印', music: '配乐', direction: '方向', format: '格式', interval: '间隔', count: '数量', opacity: '透明度', grid: '布局' }
  const values = Object.entries(options).filter(([, value]) => value != null).map(([key, value]) => {
    const select = byId(({ mode: 'audio-mode', position: 'watermark-position', rate: 'speed-rate' })[key] || key)
    const name = select?.selectedOptions?.[0]?.textContent
    return `${labels[key] || key} ${name || (value === '' ? '至结尾' : value)}`
  })
  return [elements.operation.selectedOptions[0].textContent, ...values, outputDir || '首个视频所在目录'].join(' · ')
}

function askRetry(targets) {
  if (running || !targets.length) return
  let current
  try { current = describeOptions(readOptions()) } catch (error) { message(error.message, true); return }
  retryJobs = targets
  byId('retry-title').textContent = `确认重试 ${targets.length} 项`
  byId('retry-current').textContent = `本次使用 ${current}`
  byId('retry-list').replaceChildren(...targets.map(job => {
    const row = document.createElement('li')
    row.textContent = `${job.name} · ${job.last === current ? '沿用上次参数' : '上次使用 ' + job.last}`
    return row
  }))
  byId('retry-dialog').showModal()
}

async function startBatch(pending) {
  if (!bridge || running) return
  let options
  let batchDir
  if (!pending.length) return
  try {
    options = readOptions()
    if (pending.some(job => !mediaConflict(job.info, operation, options))) {
      batchDir = bridge.createBatchOutput(outputDir, pending[0].path)
    }
  } catch (error) { message(error.message, true); return }
  onlyFailed = false
  const description = describeOptions(options)
  if (batchDir) {
    lastBatchDir = batchDir
    elements.batchFolder.hidden = false
    elements.batchFolder.title = batchDir
  }
  stopRequested = false
  setRunning(true)
  message(`正在${elements.operation.selectedOptions[0].textContent}，共 ${pending.length} 个视频`)
  for (const job of pending) {
    if (stopRequested) break
    job.status = 'running'
    job.error = ''
    job.last = description
    job.progress = 0
    render()
    try {
      const conflict = mediaConflict(job.info, operation, options)
      if (conflict) throw new Error(conflict)
      job.output = await bridge.runJob({ input: job.path, outputDir: batchDir, operation, options }, progress => {
        updateJobProgress(job, progress?.percent)
      })
      job.status = 'done'
      job.progress = 100
    } catch (error) {
      if (error.message === '任务已取消') stopRequested = true
      job.status = stopRequested ? 'canceled' : 'failed'
      job.error = error.message || String(error)
    }
    render()
  }
  setRunning(false)
  const succeeded = pending.filter(job => job.status === 'done').length
  const failed = pending.filter(job => job.status === 'failed').length
  message(
    stopRequested
      ? (succeeded ? `已取消（已完成 ${succeeded} 个，未开始的任务仍在队列中）` : '已取消，未开始的任务仍在队列中')
      : `本轮完成 ${succeeded} 个视频${failed ? `，${failed} 个失败` : ''}`,
    Boolean(failed),
  )
}

function enhanceSelect(selectId, { cols = 'cols-1', compact = false, descriptions = {} } = {}) {
  const select = document.getElementById(selectId)
  if (!select) return
  select.classList.add('sr-only-select')
  select.tabIndex = -1
  const group = document.createElement('div')
  group.className = `preset-grid ${cols}`
  group.setAttribute('role', 'group')
  const label = document.querySelector(`label[for="${selectId}"]`)
  if (label) group.setAttribute('aria-label', label.textContent)
  const buttons = [...select.options].map(option => {
    const card = document.createElement('button')
    card.type = 'button'
    card.className = `preset-card${compact ? ' compact' : ''}`
    card.dataset.value = option.value
    const [titlePart, subtitlePart] = option.textContent.split(' · ')
    const title = document.createElement('strong')
    title.textContent = titlePart
    card.append(title)
    const desc = descriptions[option.value] || subtitlePart
    if (desc) {
      const sub = document.createElement('small')
      sub.textContent = desc
      card.append(sub)
    }
    card.addEventListener('click', () => {
      if (select.value === option.value) return
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    group.append(card)
    return card
  })
  const sync = () => {
    for (const card of buttons) {
      const active = card.dataset.value === select.value
      card.classList.toggle('active', active)
      card.setAttribute('aria-pressed', String(active))
    }
  }
  select.addEventListener('change', sync)
  sync()
  select.after(group)
}

enhanceSelect('quality', {
  cols: 'cols-1',
  descriptions: {
    balanced: '画质与体积均衡（CRF 28）',
    small: '更紧凑体积，适合分享传输',
    high: '更高码率，保留更多画面细节',
  },
})
enhanceSelect('format', { cols: 'cols-1' })
enhanceSelect('gif-width', { cols: 'cols-3', compact: true, descriptions: { 320: 'px', 480: 'px', 720: 'px' } })
enhanceSelect('gif-fps', { cols: 'cols-3', compact: true })
enhanceSelect('direction', { cols: 'cols-2', compact: true })
enhanceSelect('audio-mode', { cols: 'cols-2' })
enhanceSelect('watermark-position', { cols: 'cols-3', compact: true })
enhanceSelect('speed-rate', { cols: 'cols-auto', compact: true })
enhanceSelect('sheet-grid', { cols: 'cols-3', compact: true })

elements.themeToggle?.addEventListener('click', cycleTheme)
systemDarkQuery?.addEventListener?.('change', () => { if (themeMode === 'system') syncThemeSurface(true) })
applyTheme(themeMode, { persist: false })

document.querySelector('#watermark-opacity')?.addEventListener('input', event => {
  const out = document.querySelector('#watermark-opacity-value')
  if (out) out.value = `${event.target.value}%`
})

elements.operation.addEventListener('change', () => {
  operation = elements.operation.value
  if (frameTime === 'end') { frame.removeAttribute('src'); frameTime = 0 }
  document.querySelectorAll('[data-for]').forEach(item => { item.hidden = item.dataset.for !== operation })
  syncToolnav()
  render()
})
const toolGroups = [...elements.operation.querySelectorAll('optgroup')]
const categoryRail = document.querySelector('#category-rail')
const toolList = document.querySelector('#tool-list')
toolGroups.forEach((group, index) => {
  const control = document.createElement('button')
  control.type = 'button'
  control.className = 'category-button'
  control.dataset.lock = ''
  control.append(icon(['grid', 'scissors', 'folder', 'audio'][index]), document.createTextNode(group.label))
  control.addEventListener('click', () => {
    if (group.contains(elements.operation.selectedOptions[0])) return
    elements.operation.value = group.querySelector('option').value
    elements.operation.dispatchEvent(new Event('change'))
  })
  categoryRail.append(control)
})
function syncToolnav() {
  const index = toolGroups.findIndex(group => [...group.querySelectorAll('option')].some(option => option.value === operation))
  categoryRail.querySelectorAll('button').forEach((control, groupIndex) => {
    control.classList.toggle('active', groupIndex === index)
    control.setAttribute('aria-pressed', String(groupIndex === index))
  })
  if (toolList.dataset.group !== String(index)) {
    toolList.dataset.group = String(index)
    toolList.replaceChildren()
    for (const option of toolGroups[index].querySelectorAll('option')) {
      const control = document.createElement('button')
      control.type = 'button'
      control.className = 'tool-button'
      control.dataset.lock = ''
      control.dataset.operation = option.value
      control.textContent = option.textContent
      control.addEventListener('click', () => {
        elements.operation.value = option.value
        elements.operation.dispatchEvent(new Event('change'))
      })
      toolList.append(control)
    }
  }
  toolList.querySelectorAll('button').forEach(control => {
    const active = control.dataset.operation === operation
    control.classList.toggle('active', active)
    control.setAttribute('aria-pressed', String(active))
  })
  document.querySelector('.settings-heading h2').textContent = `${elements.operation.selectedOptions[0].textContent}参数`
}
syncToolnav()
document.querySelector('#audio-mode').addEventListener('change', event => {
  document.querySelector('#gain-setting').hidden = event.target.value !== 'gain'
  document.querySelector('#music-setting').hidden = event.target.value !== 'replace'
})
document.querySelector('#choose-watermark').addEventListener('click', () => {
  if (!bridge) return
  try {
    const selected = bridge.chooseWatermark()
    if (selected) { watermarkPath = selected; document.querySelector('#watermark-file').textContent = selected.split(/[\\/]/).pop(); document.querySelector('#watermark-file').title = selected }
  } catch (error) { message(error.message, true) }
})
document.querySelector('#choose-music').addEventListener('click', () => {
  if (!bridge) return
  try {
    const selected = bridge.chooseMusic()
    if (selected) { musicPath = selected; document.querySelector('#music-file').textContent = selected.split(/[\\/]/).pop(); document.querySelector('#music-file').title = selected }
  } catch (error) { message(error.message, true) }
})

elements.add.addEventListener('click', () => {
  if (running) return
  try { addFiles(bridge.chooseFiles()) } catch (error) { message(error.message, true) }
})
document.querySelector('#add-empty').addEventListener('click', () => elements.add.click())
elements.settingsButton.addEventListener('click', () => elements.settings.showModal())
document.querySelector('#output-settings').addEventListener('click', () => elements.settings.showModal())
document.querySelector('#close-settings').addEventListener('click', () => elements.settings.close())
elements.settings.addEventListener('click', event => {
  const bounds = elements.settings.getBoundingClientRect()
  if (event.target === elements.settings && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) elements.settings.close()
})
elements.resetOutput.addEventListener('click', () => {
  outputDir = ''
  elements.outputLabel.textContent = '首个视频所在目录'
  elements.outputLabel.title = '首个视频所在目录'
  document.querySelector('#footer-output').textContent = '首个视频所在目录'
  elements.resetOutput.disabled = true
})
elements.output.addEventListener('click', () => {
  try {
    const selected = bridge.chooseOutput()
    if (!selected) return
    outputDir = selected
    elements.outputLabel.textContent = selected
    elements.outputLabel.title = selected
    document.querySelector('#footer-output').textContent = selected
    elements.resetOutput.disabled = false
  } catch (error) { message(error.message, true) }
})
elements.start.addEventListener('click', () => startBatch(jobs.filter(job => job.status === 'queued')))
byId('only-failed').addEventListener('click', () => { onlyFailed = !onlyFailed; render() })
byId('retry-canceled').addEventListener('click', () => askRetry(jobs.filter(job => job.status === 'canceled')))
byId('retry-failed').addEventListener('click', () => askRetry(jobs.filter(job => job.status === 'failed')))
byId('retry-close').addEventListener('click', () => byId('retry-dialog').close())
byId('requeue').addEventListener('click', () => {
  for (const job of retryJobs) Object.assign(job, { status: 'queued', progress: 0, error: '' })
  onlyFailed = false
  byId('retry-dialog').close()
  render()
})
byId('retry-dialog').addEventListener('close', () => { retryJobs = [] })
byId('retry-confirm').addEventListener('click', () => {
  const targets = retryJobs
  byId('retry-dialog').close()
  void startBatch(targets)
})
byId('toggle-queue').addEventListener('click', event => {
  const collapsed = document.querySelector('.queue').classList.toggle('collapsed')
  event.currentTarget.setAttribute('aria-expanded', String(!collapsed))
  event.currentTarget.textContent = collapsed ? '展开列表' : '收起列表'
})
elements.batchFolder.addEventListener('click', () => openOutput(lastBatchDir))
elements.cancel.addEventListener('click', () => { stopRequested = true; bridge.cancel(); elements.cancel.disabled = true; message('正在取消任务') })
elements.clear.addEventListener('click', () => { if (running) return; for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].status === 'done') jobs.splice(i, 1); render() })
elements.clearAll?.addEventListener('click', () => { if (running || !jobs.length) return; jobs.splice(0, jobs.length); render(); message('已清空队列') })

document.addEventListener('dragover', event => {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = running ? 'none' : 'copy'
  if (elements.dropOverlay) elements.dropOverlay.hidden = running
})
document.addEventListener('dragleave', event => {
  if (elements.dropOverlay && (event.clientX <= 0 || event.clientY <= 0)) elements.dropOverlay.hidden = true
})
document.addEventListener('drop', () => {
  if (elements.dropOverlay) elements.dropOverlay.hidden = true
})

window.addEventListener('beforeunload', () => {
  if (running) bridge?.cancel?.()
})

if (bridge) bridge.onFiles(paths => {
  if (running) { message('正在处理视频，请等待完成后再添加', true); return }
  try { addFiles(bridge.addFiles(paths)) } catch (error) { message(error.message, true) }
})
else {
  elements.add.disabled = true
  document.querySelector('#add-empty').disabled = true
  elements.output.disabled = true
  document.querySelector('#choose-watermark').disabled = true
  document.querySelector('#choose-music').disabled = true
  message('请在 uTools 中打开插件以选择和处理本地视频')
}
elements.resetOutput.disabled = true
render()
