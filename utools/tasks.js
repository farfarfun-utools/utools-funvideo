const path = require('node:path')

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.wmv', '.flv', '.m4v'])
const MUSIC_EXTENSIONS = new Set(['.mp3', '.m4a', '.wav', '.flac', '.ogg'])
const OPERATIONS = new Set(['compress', 'trim', 'resize', 'convert', 'animate', 'transform', 'audio', 'crop', 'watermark', 'cover', 'speed', 'frames', 'sheet'])
const MAX_TIME_SECONDS = 86400

function parseNumber(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return Number.NaN
}

function escapeFramesDir(output) {
  if (typeof output !== 'string' || !output.includes('%')) return output
  const dir = path.dirname(output)
  const base = path.basename(output)
  return path.join(dir.replace(/%/g, '%%'), base)
}

function validateInput(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || !VIDEO_EXTENSIONS.has(path.extname(input).toLowerCase())) {
    throw new Error('请选择受支持的视频文件')
  }
  return input
}

function outputName(input, operation, options = {}) {
  validateInput(input)
  options = options || {}
  const base = path.basename(input, path.extname(input))
  const suffix = { compress: '压缩', trim: '裁剪', resize: '尺寸', convert: '转换', animate: '动图', transform: '变换', audio: { extract: '音频', mute: '静音', gain: '音量', replace: '配乐' }[options.mode || 'extract'], crop: '画面裁剪', watermark: '水印', cover: '封面', speed: '变速', frames: '帧', sheet: '缩略图拼图' }[operation]
  if (!suffix) throw new Error('不支持的处理方式')
  const extension = operation === 'audio' ? (['mute', 'gain', 'replace'].includes(options.mode) ? 'mp4' : 'm4a') : operation === 'animate' ? 'gif' : ['cover', 'frames', 'sheet'].includes(operation) ? 'jpg' : operation === 'convert' ? options.format : 'mp4'
  if (!['mp4', 'mkv', 'webm', 'm4a', 'gif', 'jpg'].includes(extension)) throw new Error('不支持的输出格式')
  return `${base}_${suffix}.${extension}`
}

function buildArgs(job, output) {
  if (!job || !OPERATIONS.has(job.operation)) throw new Error('不支持的处理方式')
  const input = validateInput(job.input)
  const options = job.options || {}
  const common = ['-hide_banner', '-n', '-i', input]
  const map = ['-map', '0:v:0', '-map', '0:a:0?']
  const h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k']
  const mp4 = [...h264, '-movflags', '+faststart']
  let args

  switch (job.operation) {
    case 'compress': {
      const quality = { small: '32', balanced: '28', high: '23' }[options.quality]
      if (!quality) throw new Error('请选择压缩质量')
      args = [...common, ...map, ...mp4, '-crf', quality, '-preset', 'medium']
      break
    }
    case 'trim': {
      const start = parseNumber(options.start)
      const end = options.end === '' || options.end == null || (typeof options.end === 'string' && options.end.trim() === '') ? null : parseNumber(options.end)
      if (!Number.isFinite(start) || start < 0 || start > MAX_TIME_SECONDS || (end !== null && (!Number.isFinite(end) || end <= start || end > MAX_TIME_SECONDS))) {
        throw new Error('裁剪时间必须为 0 至 86400 之间的秒数，结束时间须晚于开始时间')
      }
      const duration = end === null ? null : Number((end - start).toFixed(6))
      args = ['-hide_banner', '-n', '-ss', String(start), '-i', input, ...(duration === null ? [] : ['-t', String(duration)]), ...map, ...mp4, '-crf', '23']
      break
    }
    case 'resize': {
      const width = parseNumber(options.width)
      if (!Number.isInteger(width) || width < 160 || width > 7680 || width % 2) throw new Error('宽度必须是 160 至 7680 的偶数')
      args = [...common, ...map, '-vf', `scale=${width}:-2`, ...mp4, '-crf', '23']
      break
    }
    case 'convert': {
      if (!['mp4', 'mkv', 'webm'].includes(options.format)) throw new Error('不支持的输出格式')
      args = options.format === 'webm'
        ? [...common, ...map, '-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-c:a', 'libopus']
        : [...common, ...map, ...(options.format === 'mp4' ? mp4 : h264), '-crf', '23']
      break
    }
    case 'animate': {
      const fps = parseNumber(options.fps)
      const width = parseNumber(options.width)
      const duration = parseNumber(options.duration)
      if (!Number.isInteger(fps) || fps < 1 || fps > 30 || !Number.isInteger(width) || width < 160 || width > 1920 || width % 2 || !Number.isFinite(duration) || duration < 1 || duration > 30) {
        throw new Error('动图帧率、宽度或时长无效')
      }
      const filter = `trim=duration=${duration},fps=${fps},scale=${width}:-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`
      args = [...common, '-t', String(duration), '-filter_complex', filter, '-an', '-loop', '0']
      break
    }
    case 'transform': {
      const filter = { hflip: 'hflip', vflip: 'vflip', clockwise: 'transpose=1', counterclockwise: 'transpose=2', rotate180: 'hflip,vflip' }[options.direction]
      if (!filter) throw new Error('请选择旋转或翻转方向')
      args = [...common, ...map, '-vf', filter, ...mp4, '-crf', '23']
      break
    }
    case 'crop': {
      const x = parseNumber(options.x)
      const y = parseNumber(options.y)
      const width = parseNumber(options.width)
      const height = parseNumber(options.height)
      if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 2 || height < 2 || [x, y, width, height].some(value => value % 2)) throw new Error('画面裁剪坐标和尺寸必须是非负偶数，宽高至少为 2')
      args = [...common, ...map, '-vf', `crop=${width}:${height}:${x}:${y}`, ...mp4, '-crf', '23']
      break
    }
    case 'watermark': {
      const { image, position } = options
      const width = parseNumber(options.width)
      const opacity = parseNumber(options.opacity)
      if (typeof image !== 'string' || !path.isAbsolute(image) || !['.png', '.jpg', '.jpeg', '.webp'].includes(path.extname(image).toLowerCase())) throw new Error('请选择水印图片')
      if (!Number.isInteger(width) || width < 16 || width > 2000 || !Number.isFinite(opacity) || opacity < 0.1 || opacity > 1) throw new Error('水印尺寸或透明度无效')
      const point = { 'bottom-right': 'W-w-24:H-h-24', 'bottom-left': '24:H-h-24', 'top-right': 'W-w-24:24', 'top-left': '24:24', center: '(W-w)/2:(H-h)/2' }[position]
      if (!point) throw new Error('水印位置无效')
      args = [...common, '-i', image, '-filter_complex', `[1:v]scale=${width}:-1,format=rgba,colorchannelmixer=aa=${opacity}[wm];[0:v][wm]overlay=${point}[v]`, '-map', '[v]', '-map', '0:a:0?', ...mp4, '-crf', '23']
      break
    }
    case 'cover': {
      const time = parseNumber(options.time)
      if (!Number.isFinite(time) || time < 0 || time > MAX_TIME_SECONDS) throw new Error('封面时间必须为 0 至 86400 之间的秒数')
      args = ['-hide_banner', '-n', '-ss', String(time), '-i', input, '-map', '0:v:0', '-frames:v', '1', '-update', '1', '-q:v', '2']
      break
    }
    case 'speed': {
      const rate = parseNumber(options.rate)
      if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) throw new Error('变速倍数必须在 0.5 至 2 之间')
      args = [...common, ...map, '-vf', `setpts=PTS/${rate}`, '-af', `atempo=${rate}`, ...mp4, '-crf', '23']
      break
    }
    case 'sheet': {
      const grid = parseNumber(options.grid)
      const interval = parseNumber(options.interval)
      if (![2, 3, 4].includes(grid) || !Number.isFinite(interval) || interval < 0.1 || interval > 3600) throw new Error('拼图网格或采样间隔无效')
      const filters = [
        `select='isnan(prev_selected_t)+gt(floor((t-start_t)/${interval}),floor((prev_selected_t-start_t)/${interval}))'`,
        `trim=end_frame=${grid * grid}`,
        "scale='max(2,trunc(min(320,180*dar)/2)*2)':'max(2,trunc(min(180,320/dar)/2)*2)'",
        'setsar=1',
        'pad=320:180:(ow-iw)/2:(oh-ih)/2',
        `tile=${grid}x${grid}`,
      ]
      args = [...common, '-map', '0:v:0', '-vf', filters.join(','), '-frames:v', '1', '-update', '1', '-q:v', '2']
      break
    }
    case 'frames': {
      const interval = parseNumber(options.interval)
      const count = parseNumber(options.count)
      if (!Number.isFinite(interval) || interval < 0.1 || interval > 3600 || !Number.isInteger(count) || count < 1 || count > 100) throw new Error('抽帧间隔或数量无效')
      args = [...common, '-map', '0:v:0', '-vf', `fps=1/${interval}`, '-frames:v', String(count), '-q:v', '2']
      break
    }
    case 'audio': {
      const mode = options.mode || 'extract'
      if (mode === 'extract') args = [...common, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '192k']
      else if (mode === 'mute') args = [...common, '-map', '0:v:0', '-an', ...mp4, '-crf', '23']
      else if (mode === 'gain') {
        const level = parseNumber(options.level)
        if (!Number.isFinite(level) || level < 0.25 || level > 4) throw new Error('音量倍数必须在 0.25 至 4 之间')
        args = [...common, '-map', '0:v:0', '-map', '0:a:0', '-af', `volume=${level}`, ...mp4, '-crf', '23']
      } else if (mode === 'replace') {
        const music = options.music
        if (typeof music !== 'string' || !path.isAbsolute(music) || !MUSIC_EXTENSIONS.has(path.extname(music).toLowerCase())) throw new Error('请选择受支持的背景音乐文件')
        args = [...common, '-stream_loop', '-1', '-i', music, '-map', '0:v:0', '-map', '1:a:0', ...mp4, '-crf', '23', '-shortest']
      } else throw new Error('不支持的音频操作')
      break
    }
  }
  const finalOutput = job.operation === 'frames' ? escapeFramesDir(output) : output
  return [...args, finalOutput]
}

function readMediaInfo(log) {
  const input = log.split(/Stream mapping:|Output #0/)[0]
  const duration = /Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(input)
  // showinfo 看到的是自动旋转后的画面，和 FFmpeg 实际裁剪的坐标系相同。
  const frame = /showinfo[^\]]*\][^\n]*\bs:(\d+)x(\d+)/i.exec(log) ||
    /\bs:(\d+)x(\d+)\s+i:[PTB?]/i.exec(log)
  const video = /Stream #0:\d+[^\n]*?Video:/.test(input)
  return {
    duration: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : null,
    width: frame ? Number(frame[1]) : null,
    height: frame ? Number(frame[2]) : null,
    audio: video ? /Stream #0:\d+[^\n]*?Audio:/.test(input) : null,
  }
}

module.exports = { readMediaInfo, VIDEO_EXTENSIONS, MUSIC_EXTENSIONS, validateInput, outputName, buildArgs }
