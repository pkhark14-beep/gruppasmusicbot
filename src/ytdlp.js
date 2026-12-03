/**
 * Утилиты для поиска треков, получения аудиопотоков и скачивания файлов
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { config } from './config.js';

const execFileAsync = promisify(execFile);

const COOKIES_PATH = '/etc/secrets/cookies.txt';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PUBLIC_PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.moomoo.me',
];

function getProxyUrl() {
  return (
    process.env.YTDLP_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ''
  ).trim();
}

function hasValidCookiesFile() {
  try {
    if (!fs.existsSync(COOKIES_PATH)) return false;
    const stat = fs.statSync(COOKIES_PATH);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function buildDirectArgs(url) {
  const args = [
    '--js-runtimes', 'node',
    '--no-playlist',
    '--no-warnings',
    '--user-agent', DEFAULT_USER_AGENT,
  ];

  const proxy = getProxyUrl();
  if (proxy) {
    args.push('--proxy', proxy);
  }

  if (hasValidCookiesFile() && (url.includes('youtube.com') || url.includes('youtu.be'))) {
    args.push('--cookies', COOKIES_PATH);
  }

  return args;
}

function extractYouTubeId(rawUrl = '') {
  const match =
    rawUrl.match(/[?&]v=([^&]+)|\/vi\/([^/]+)|\/watch\?v=([^&]+)/) ||
    rawUrl.match(/\/([a-zA-Z0-9_-]{11})(?:\?|$)/);
  return match ? match[1] || match[2] || match[3] || match[1] : null;
}

/**
 * Ищет список треков по текстовому запросу (iTunes + Piped)
 * @param {string} query
 * @param {number} limit
 * @returns {Promise<Array>}
 */
export async function searchTracks(query, limit = 8) {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];
  const encoded = encodeURIComponent(cleanQuery);
  const results = [];

  // 1. iTunes Search API
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encoded}&media=music&entity=song&limit=${limit}`,
      {
        headers: { 'User-Agent': DEFAULT_USER_AGENT },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const items = Array.isArray(data?.results) ? data.results : [];
      for (const item of items) {
        if (!item?.previewUrl) continue;
        results.push({
          title: `${item.artistName || 'Неизвестный'} — ${item.trackName || cleanQuery}`,
          query: `${item.artistName || ''} ${item.trackName || cleanQuery}`.trim(),
          url: item.previewUrl,
          duration: Math.round((item.trackTimeMillis || 30000) / 1000),
          thumbnail: item.artworkUrl100 || '',
          source: 'itunes',
        });
      }
    }
  } catch {
    // Игнорируем ошибку поиска в iTunes
  }

  // 2. Дополняем результатами из Piped API, если нужно
  if (results.length < limit) {
    for (const baseUrl of PUBLIC_PIPED_INSTANCES) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(
          `${baseUrl}/search?q=${encoded}&filter=music_songs`,
          {
            headers: { 'User-Agent': DEFAULT_USER_AGENT },
            signal: controller.signal,
          }
        );
        clearTimeout(timer);

        if (!res.ok) continue;
        const data = await res.json();
        const items = Array.isArray(data?.items) ? data.items : [];

        for (const item of items) {
          if (results.length >= limit) break;
          const videoId = extractYouTubeId(item?.url || '');
          if (!videoId) continue;

          results.push({
            title: item.title || cleanQuery,
            query: item.title || cleanQuery,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            videoId,
            pipedBase: baseUrl,
            duration: Number(item.duration || 0),
            thumbnail: item.thumbnail || '',
            source: 'piped',
          });
        }

        if (results.length > 0) break;
      } catch {
        // Следующий Piped-инстанс
      }
    }
  }

  return results.slice(0, limit);
}

/**
 * Находит лучший доступный аудиопоток для запроса
 */
async function resolveBestStream(query) {
  const trimmed = query.trim();

  // Если передан прямой URL и настроен прокси — пробуем yt-dlp
  if ((trimmed.startsWith('http://') || trimmed.startsWith('https://')) && getProxyUrl()) {
    try {
      const { stdout } = await execFileAsync(
        config.ytDlpPath,
        [
          ...buildDirectArgs(trimmed),
          '--no-download',
          '--get-url',
          '--get-title',
          '--get-duration',
          '--get-thumbnail',
          '--format', 'bestaudio[ext=m4a]/bestaudio/best',
          trimmed,
        ],
        { timeout: 30000, maxBuffer: 2 * 1024 * 1024 }
      );

      const lines = stdout.trim().split('\n').map((l) => l.trim()).filter(Boolean);
      const urlLine = lines.find((l) => l.startsWith('http://') || l.startsWith('https://'));

      if (urlLine) {
        const otherLines = lines.filter((l) => l !== urlLine);
        const title = otherLines[0] || query;
        const durationRaw = otherLines[1] || '0';
        const thumbnailLine = otherLines.find((l) => l.startsWith('http') && l !== urlLine) || '';
        const duration = /^\d+$/.test(durationRaw)
          ? parseInt(durationRaw, 10)
          : durationRaw.split(':').reduce((acc, part) => acc * 60 + (parseInt(part, 10) || 0), 0);

        return {
          url: urlLine,
          title,
          duration,
          thumbnail: thumbnailLine,
          format: 'm4a',
        };
      }
    } catch {
      // Переходим к резервным источникам
    }
  }

  const found = await searchTracks(trimmed, 5);

  // Сначала пробуем вытянуть аудиопоток через Piped
  for (const track of found) {
    if (track.source !== 'piped' || !track.videoId) continue;
    const bases = track.pipedBase
      ? [track.pipedBase, ...PUBLIC_PIPED_INSTANCES.filter((b) => b !== track.pipedBase)]
      : PUBLIC_PIPED_INSTANCES;

    for (const baseUrl of bases) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`${baseUrl}/streams/${track.videoId}`, {
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!res.ok) continue;
        const data = await res.json();
        const audioStreams = Array.isArray(data?.audioStreams)
          ? data.audioStreams.filter((s) => s?.url)
          : [];

        if (audioStreams.length === 0) continue;
        audioStreams.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        const best = audioStreams[0];

        return {
          url: best.url,
          title: data.title || track.title,
          duration: Number(data.duration || track.duration || 0),
          thumbnail: data.thumbnailUrl || track.thumbnail || '',
          format: best.mimeType?.includes('mp4') ? 'm4a' : 'audio',
        };
      } catch {
        // Следующий инстанс
      }
    }
  }

  // Запасной вариант — превью из iTunes
  const itunesTrack = found.find((t) => t.source === 'itunes' && t.url);
  if (itunesTrack) {
    return {
      url: itunesTrack.url,
      title: `${itunesTrack.title} (превью)`,
      duration: itunesTrack.duration || 30,
      thumbnail: itunesTrack.thumbnail || '',
      format: 'm4a',
      isPreview: true,
    };
  }

  return null;
}

/**
 * Скачивает аудиопоток во временный файл и конвертирует в .m4a через ffmpeg
 */
async function downloadFromDirectUrl(streamUrl, outputPath) {
  const rawPath = `${outputPath}.raw`;
  const finalM4aPath = `${outputPath}.m4a`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  const response = await fetch(streamUrl, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT },
    signal: controller.signal,
  });
  clearTimeout(timer);

  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} при скачивании потока`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1024) {
    throw new Error('Скачанный поток слишком мал или пуст');
  }

  fs.writeFileSync(rawPath, buffer);

  try {
    await execFileAsync(
      config.ffmpegPath,
      [
        '-y',
        '-i', rawPath,
        '-vn',
        '-c:a', 'aac',
        '-b:a', '192k',
        finalM4aPath,
      ],
      { timeout: 60000 }
    );
    cleanupFile(rawPath);
    return finalM4aPath;
  } catch {
    fs.renameSync(rawPath, finalM4aPath);
    return finalM4aPath;
  }
}

export async function checkTools() {
  const errors = [];
  let ffmpeg = false;
  let ytDlp = false;

  try {
    await execFileAsync(config.ffmpegPath, ['-version'], { timeout: 5000 });
    ffmpeg = true;
    console.log('✓ ffmpeg найден');
  } catch (error) {
    errors.push('ffmpeg не найден в PATH. Установите ffmpeg: https://ffmpeg.org/download.html');
    console.error('✗ ffmpeg не найден:', error.message);
  }

  try {
    await execFileAsync(config.ytDlpPath, ['--version'], { timeout: 5000 });
    ytDlp = true;
    console.log('✓ yt-dlp найден');
  } catch (error) {
    errors.push('yt-dlp не найден в PATH. Установите yt-dlp: https://github.com/yt-dlp/yt-dlp');
    console.error('✗ yt-dlp не найден:', error.message);
  }

  if (hasValidCookiesFile()) {
    console.log(`✓ Найден cookies файл: ${COOKIES_PATH}`);
  } else {
    console.log('ℹ️ Файл /etc/secrets/cookies.txt не найден или пуст — YouTube-cookies не используются');
  }

  if (getProxyUrl()) {
    console.log('✓ Настроен прокси для yt-dlp');
  }

  return { ffmpeg, ytDlp, errors };
}

export async function getAudioStreamUrl(query) {
  const stream = await resolveBestStream(query);
  if (stream?.url) {
    return stream;
  }
  throw new Error(`Не удалось найти аудио для "${query}"`);
}

export async function downloadAudio(query, outputPath) {
  const tempDir = path.dirname(outputPath);
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  const stream = await resolveBestStream(query);
  if (!stream?.url) {
    throw new Error(`Не удалось найти аудио для "${query}"`);
  }

  const actualPath = await downloadFromDirectUrl(stream.url, outputPath);
  const stats = fs.statSync(actualPath);
  const duration = await getAudioDuration(actualPath);

  return {
    filePath: actualPath,
    title: stream.title || query,
    duration,
    thumbnail: stream.thumbnail || '',
    filesize: stats.size,
  };
}

export function cleanupFile(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log(`Временный файл удален: ${filePath}`);
    }
  } catch (error) {
    console.error('Ошибка удаления временного файла:', error.message);
  }
}

export async function getAudioDuration(filePath) {
  try {
    const args = [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ];
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: 10000 });
    return Math.round(parseFloat(stdout.trim()) || 0);
  } catch {
    return 0;
  }
}
