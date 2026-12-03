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
 * Собирает общие флаги для yt-dlp.
 */
function buildBaseArgs({ useCookies = false, isSoundCloud = false, clientHint = '' } = {}) {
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

  if (useCookies && hasValidCookiesFile()) {
    args.push('--cookies', COOKIES_PATH);
  }

  if (clientHint) {
    args.push('--extractor-args', clientHint);
  }

  if (isSoundCloud) {
    args.push('--referer', 'https://soundcloud.com/');
    args.push('--add-header', 'Accept-Language:ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7');
  }

  return args;
}

/**
 * Формирует список кандидатов запросов по приоритету.
 */
function buildSearchCandidates(query) {
  const trimmed = query.trim();

  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('ytsearch') ||
    trimmed.startsWith('ytmsearch') ||
    trimmed.startsWith('scsearch')
  ) {
    const isSc = trimmed.startsWith('scsearch') || trimmed.includes('soundcloud.com');
    const isYt =
      trimmed.startsWith('ytsearch') ||
      trimmed.startsWith('ytmsearch') ||
      trimmed.includes('youtube.com') ||
      trimmed.includes('youtu.be');

    return [
      {
        target: trimmed,
        useCookies: isYt && hasValidCookiesFile(),
        isSoundCloud: isSc,
        clientHint: isYt ? 'youtube:player_client=web_safari,android,tv' : '',
      },
    ];
  }

  const candidates = [];
  const hasCookies = hasValidCookiesFile();

  if (hasCookies) {
    candidates.push({
      target: `ytmsearch1:${trimmed}`,
      useCookies: true,
      isSoundCloud: false,
      clientHint: 'youtube:player_client=web_safari,android',
    });
    candidates.push({
      target: `ytsearch1:${trimmed}`,
      useCookies: true,
      isSoundCloud: false,
      clientHint: 'youtube:player_client=web_safari,android,tv',
    });
  }

  candidates.push({
    target: `ytmsearch1:${trimmed}`,
    useCookies: false,
    isSoundCloud: false,
    clientHint: 'youtube:player_client=android,web_safari',
  });

  candidates.push({
    target: `ytsearch1:${trimmed}`,
    useCookies: false,
    isSoundCloud: false,
    clientHint: 'youtube:player_client=android,tv',
  });

  candidates.push({
    target: `scsearch1:${trimmed}`,
    useCookies: false,
    isSoundCloud: true,
    clientHint: '',
  });

  return candidates;
}

/**
 * Резервный поиск трека и аудиопотока через открытые API/каталоги,
 * если yt-dlp на IP сервера не смог пройти защиту YouTube/SoundCloud.
 */
async function searchFallbackAudio(query) {
  const encodedQuery = encodeURIComponent(query.trim());

  // 1. Поиск трека через Piped API (прокси-инстансы YouTube)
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

      const videoIdMatch = firstItem.url.match(/[?&]v=([^&]+)|\/vi\/([^/]+)|\/watch\?v=([^&]+)/) ||
        firstItem.url.match(/\/([a-zA-Z0-9_-]{11})(?:\?|$)/);
      const videoId = videoIdMatch
        ? videoIdMatch[1] || videoIdMatch[2] || videoIdMatch[3] || videoIdMatch[1]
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

  // 2. Резервный поиск аудиопревью через iTunes Search API (работает без ключей)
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
    // Ничего не нашли в резерве
  }

  return null;
}

/**
 * Скачивает файл по прямой ссылке и при необходимости перегоняет в .m4a через ffmpeg.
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
    const fallbackAudioPath = `${outputPath}.m4a`;
    fs.renameSync(rawPath, fallbackAudioPath);
    return fallbackAudioPath;
  }
}

/**
 * Выполняет команду yt-dlp по списку кандидатов до первого успешного результата.
 */
async function runAcrossCandidates(query, buildCommandArgs, timeout = 30000, maxBuffer = 2 * 1024 * 1024) {
  const candidates = buildSearchCandidates(query);
  let lastError = null;

  for (const candidate of candidates) {
    try {
      const args = buildCommandArgs(candidate);
      return await execFileAsync(config.ytDlpPath, args, { timeout, maxBuffer });
    } catch (error) {
      lastError = error;
      console.warn(
        `⚠️ Попытка не удалась (${candidate.target}, cookies=${candidate.useCookies}): ${error.message.split('\n')[0]}`
      );
    }
  }

  throw lastError || new Error(`Не удалось выполнить yt-dlp для "${query}"`);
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
 * Получает прямую ссылку на аудиопоток через yt-dlp (или резервный источник)
 */
export async function getAudioStreamUrl(query) {
  try {
    const { stdout } = await runAcrossCandidates(
      query,
      (candidate) => [
        ...buildBaseArgs(candidate),
        '--no-download',
        '--get-url',
        '--get-title',
        '--get-duration',
        '--get-thumbnail',
        '--format', 'bestaudio[ext=m4a]/bestaudio/best',
        candidate.target,
      ],
      30000,
      2 * 1024 * 1024
    );

    const lines = stdout.trim().split('\n').map((l) => l.trim()).filter(Boolean);
    const urlLine = lines.find((l) => l.startsWith('http://') || l.startsWith('https://'));

    if (!urlLine) {
      throw new Error('В выводе yt-dlp отсутствует ссылка на поток');
    }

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
  } catch (ytError) {
    const fallback = await searchFallbackAudio(query);
    if (fallback?.url) {
      console.log(`ℹ️ Использован резервный источник потока для "${query}": ${fallback.title}`);
      return fallback;
    }

    console.error('Ошибка получения аудиопотока:', ytError.message);
    throw new Error(`Не удалось найти аудио для "${query}": ${ytError.message}`);
  }
}

/**
 * Скачивает аудиофайл во временную папку через yt-dlp (или резервный поток + ffmpeg)
 */
export async function downloadAudio(query, outputPath) {
  const tempDir = path.dirname(outputPath);
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  try {
    await runAcrossCandidates(
      query,
      (candidate) => [
        ...buildBaseArgs(candidate),
        '--extract-audio',
        '--audio-format', 'm4a',
        '--audio-quality', '0',
        '--output', `${outputPath}.%(ext)s`,
        '--embed-thumbnail',
        '--add-metadata',
        candidate.target,
      ],
      120000,
      2 * 1024 * 1024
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
  } catch (ytError) {
    const fallback = await searchFallbackAudio(query);
    if (fallback?.url) {
      try {
        console.log(`ℹ️ Скачиваю через резервный источник для "${query}": ${fallback.title}`);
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
      } catch (fallbackError) {
        console.warn('⚠️ Резервное скачивание тоже не удалось:', fallbackError.message);
      }
    }

    console.error('Ошибка скачивания аудио:', ytError.message);
    throw new Error(`Не удалось скачать "${query}": ${ytError.message}`);
  }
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
