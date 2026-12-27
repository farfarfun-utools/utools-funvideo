export function queueCounts(jobs) {
  const counts = { queued: 0, running: 0, canceled: 0, failed: 0, done: 0 }
  for (const job of jobs) counts[job.status]++
  return counts
}

export function mediaConflict(info, operation, options) {
  if (!info) return ''
  const { width, height, duration, audio } = info
  if (operation === 'trim' && duration && (options.start >= duration || Number(options.end) > duration)) {
    return `时间超出片长 ${duration} 秒`
  }
  if (operation === 'cover' && duration && options.time >= duration) return `封面时间超出片长 ${duration} 秒`
  if (operation === 'crop' && width && height && (options.x + options.width > width || options.y + options.height > height)) {
    return `裁剪超出画面 ${width}×${height}`
  }
  if (operation === 'audio' && audio === false && ['extract', 'gain'].includes(options.mode)) return '视频没有音轨，请切换操作'
  return ''
}

export function cropBounds(a, b, info) {
  const even = (n, max) => Math.max(0, Math.min(Math.floor(max / 2), Math.round(n / 2))) * 2
  const x1 = even(a.x, info.width)
  const x2 = even(b.x, info.width)
  const y1 = even(a.y, info.height)
  const y2 = even(b.y, info.height)
  if (x1 === x2 || y1 === y2) return null
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
}
