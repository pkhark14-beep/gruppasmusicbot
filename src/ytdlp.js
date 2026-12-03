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
 * @param {Object} options
 * @param {boolean} options.useCookies - Подключать ли /etc/secrets/cookies.txt
 * @param {boolean} options.isSoundCloud - Добавлять ли заголовки для SoundCloud
 */
function buildBaseArgs({ useCookies = false, isSoundCloud = false } = {}) {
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

  if (isSoundCloud) {
    args.push('--referer', 'https://soundcloud.com/');
    args.push('--add-header', 'Accept-Language:ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7');
  }

  return args;
}

/**
 * Формирует список кандидатов запросов по приоритету:
 * - если передан URL или явный префикс поиска — использует его напрямую
 * - иначе пробует YouTube (с cookies и без), затем SoundCloud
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
      },
    ];
  }

  const candidates = [];
  const hasCookies = hasValidCookiesFile();

  if (hasCookies) {
    candidates.push({
      target: `ytsearch1:${trimmed}`,
      useCookies: true,
      isSoundCloud: false,
    });
  }

  candidates.push({
    target: `ytsearch1:${trimmed}`,
    useCookies: false,
    isSoundCloud: false,
  });

  candidates.push({
    target: `scsearch1:${trimmed}`,
    useCookies: false,
    isSoundCloud: true,
  });

  return candidates;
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
 * @returns {Promise<Object>} Результат проверки { ffmpeg: boolean, ytDlp: boolean, errors: string[] }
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
 * Получает прямую ссылку на аудиопоток через yt-dlp (без скачивания)
 * @param {string} query - Поисковый запрос "Артист - Название"
 * @returns {Promise<Object>} { url, title, duration, thumbnail, format }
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
  } catch (error) {
    console.error('Ошибка получения аудиопотока:', error.message);
    throw new Error(`Не удалось найти аудио для "${query}": ${error.message}`);
  }
}

/**
 * Скачивает аудиофайл во временную папку через yt-dlp
 * @param {string} query - Поисковый запрос
 * @param {string} outputPath - Путь для сохранения (без расширения)
 * @returns {Promise<Object>} { filePath, title, duration, thumbnail, filesize }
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
  } catch (error) {
    console.error('Ошибка скачивания аудио:', error.message);
    throw new Error(`Не удалось скачать "${query}": ${error.message}`);
  }
}

/**
 * Удаляет временный файл
 * @param {string} filePath - Путь к файлу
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
 * @param {string} filePath - Путь к файлу
 * @returns {Promise<number>} Длительность в секундах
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
