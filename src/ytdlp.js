/**
 * Утилиты для работы с yt-dlp и ffmpeg
 * Извлечение прямых ссылок на аудиопотоки и скачивание файлов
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

/**
 * Собирает флаги yt-dlp для прямых URL или работы через прокси.
 */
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

/**
 * Поиск трека и аудиопотока через резервные источники (Piped API и iTunes Search API).
 */
async function searchFallbackAudio(query) {
  const encodedQuery = encodeURIComponent(query.trim());

  // 1. Piped API
  for (const baseUrl of PUBLIC_PIPED_INSTANCES) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(
        `${baseUrl}/search?q=${encodedQuery}&filter=music_songs`,
        {
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
          signal: controller.signal,
        }
      );
      clearTimeout(timer);

      if (!res.ok) continue;
      const data = await res.json();
      const firstItem = Array.isArray(data?.items)
        ? data.items.find((item) => item?.url)
        : null;

      if (!firstItem?.url) continue;

      const videoIdMatch =
        firstItem.url.match(/[?&]v=([^&]+)|\/vi\/([^/]+)|\/watch\?v=([^&]+)/) ||
        firstItem.url.match(/\/([a-zA-Z0-9_-]{11})(?:\?|$)/);
      const videoId = videoIdMatch
        ? videoIdMatch[1] || videoIdMatch[2] || videoIdMatch[3]
        : null;

      if (!videoId) continue;

      const streamController = new AbortController();
      const streamTimer = setTimeout(() => streamController.abort(), 8000);
      const streamRes = await fetch(`${baseUrl}/streams/${videoId}`, {
        headers: { 'User-Agent': DEFAULT_USER_AGENT },
        signal: streamController.signal,
      });
      clearTimeout(streamTimer);

      if (!streamRes.ok) continue;
      const streamData = await streamRes.json();
      const audioStreams = Array.isArray(streamData?.audioStreams)
        ? streamData.audioStreams.filter((s) => s?.url)
        : [];

      if (audioStreams.length === 0) continue;

      audioStreams.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const bestAudio = audioStreams[0];

      return {
        url: bestAudio.url,
        title: streamData.title || firstItem.title || query,
        duration: Number(streamData.duration || firstItem.duration || 0),
        thumbnail: streamData.thumbnailUrl || firstItem.thumbnail || '',
        format: bestAudio.mimeType?.includes('mp4') ? 'm4a' : 'audio',
      };
    } catch {
      // Переходим к следующему инстансу
    }
  }

  // 2. iTunes Search API (превью-аудио)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodedQuery}&media=music&entity=song&limit=1`,
      {
        headers: { 'User-Agent': DEFAULT_USER_AGENT },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      const item = Array.isArray(data?.results) ? data.results[0] : null;
      if (item?.previewUrl) {
        return {
          url: item.previewUrl,
          title: `${item.artistName || ''} - ${item.trackName || query}`.trim(),
          duration: Math.round((item.trackTimeMillis || 30000) / 1000),
          thumbnail: item.artworkUrl100 || '',
          format: 'm4a',
          isPreview: true,
        };
      }
    }
  } catch {
    // Резерв не нашёл трек
  }

  return null;
}

/**
 * Скачивает файл по прямой ссылке и конвертирует в .m4a через ffmpeg.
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

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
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

/**
 * Проверяет доступность ffmpeg и yt-dlp в системе
 */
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

/**
 * Получает прямую ссылку на аудиопоток (для URL через yt-dlp при прокси, иначе через резерв)
 */
export async function getAudioStreamUrl(query) {
  const trimmed = query.trim();
  const isDirectUrl = trimmed.startsWith('http://') || trimmed.startsWith('https://');

  if (isDirectUrl && getProxyUrl()) {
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
      // Переходим к резервному источнику
    }
  }

  const fallback = await searchFallbackAudio(trimmed);
  if (fallback?.url) {
    return fallback;
  }

  throw new Error(`Не удалось найти аудио для "${query}" через доступные источники`);
}

/**
 * Скачивает аудиофайл во временную папку
 */
export async function downloadAudio(query, outputPath) {
  const tempDir = path.dirname(outputPath);
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  const trimmed = query.trim();
  const isDirectUrl = trimmed.startsWith('http://') || trimmed.startsWith('https://');

  if (isDirectUrl && getProxyUrl()) {
    try {
      await execFileAsync(
        config.ytDlpPath,
        [
          ...buildDirectArgs(trimmed),
          '--extract-audio',
          '--audio-format', 'm4a',
          '--audio-quality', '0',
          '--output', `${outputPath}.%(ext)s`,
          '--embed-thumbnail',
          '--add-metadata',
          trimmed,
        ],
        { timeout: 120000, maxBuffer: 2 * 1024 * 1024 }
      );

      const expectedPath = `${outputPath}.m4a`;
      let actualPath = expectedPath;

      if (!fs.existsSync(actualPath)) {
        const files = fs.readdirSync(tempDir);
        const baseName = path.basename(outputPath);
        const audioFile = files.find((f) => f.startsWith(baseName));
        if (!audioFile) {
          throw new Error('Файл не был создан после скачивания');
        }
        actualPath = path.join(tempDir, audioFile);
      }

      const stats = fs.statSync(actualPath);
      const duration = await getAudioDuration(actualPath);

      return {
        filePath: actualPath,
        title: query,
        duration,
        thumbnail: '',
        filesize: stats.size,
      };
    } catch {
      // Пробуем через резервный источник
    }
  }

  const fallback = await searchFallbackAudio(trimmed);
  if (fallback?.url) {
    const actualPath = await downloadFromDirectUrl(fallback.url, outputPath);
    const stats = fs.statSync(actualPath);
    const duration = await getAudioDuration(actualPath);

    return {
      filePath: actualPath,
      title: fallback.title || query,
      duration,
      thumbnail: fallback.thumbnail || '',
      filesize: stats.size,
    };
  }

  throw new Error(`Не удалось скачать "${query}" — доступные источники не вернули поток`);
}

/**
 * Удаляет временный файл
 */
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

/**
 * Получает длительность аудиофайла через ffprobe
 */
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
