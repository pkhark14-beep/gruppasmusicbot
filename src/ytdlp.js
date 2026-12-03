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

/**
 * Собирает общие флаги для yt-dlp.
 * @param {boolean} useCookies - Подключать ли cookies.txt (нужен для YouTube)
 */
function buildBaseArgs(useCookies = true) {
  const args = [
    '--js-runtimes', 'node',
    '--no-playlist',
    '--no-warnings',
  ];

  if (useCookies && fs.existsSync(COOKIES_PATH)) {
    args.push('--cookies', COOKIES_PATH);
  }

  return args;
}

/**
 * Выполняет yt-dlp по запросу с автоматическим фолбэком на SoundCloud,
 * если YouTube с сервера хостинга заблокировал запрос.
 */
async function runWithFallback(query, buildCommandArgs, timeout = 30000, maxBuffer = 1024 * 1024) {
  const ytQuery = query.startsWith('ytsearch') || query.startsWith('scsearch') || query.startsWith('http')
    ? query
    : `ytsearch1:${query}`;

  try {
    const ytArgs = buildCommandArgs(ytQuery, true);
    return await execFileAsync(config.ytDlpPath, ytArgs, { timeout, maxBuffer });
  } catch (ytError) {
    if (query.startsWith('http') || query.startsWith('scsearch')) {
      throw ytError;
    }

    console.warn('⚠️ YouTube не вернул поток, пробую резервный источник (SoundCloud)...');
    const scQuery = `scsearch1:${query}`;
    const scArgs = buildCommandArgs(scQuery, false);
    return await execFileAsync(config.ytDlpPath, scArgs, { timeout, maxBuffer });
  }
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

  return { ffmpeg, ytDlp, errors };
}

/**
 * Получает прямую ссылку на аудиопоток через yt-dlp (без скачивания)
 * @param {string} query - Поисковый запрос "Артист - Название"
 * @returns {Promise<Object>} { url, title, duration, thumbnail, format }
 */
export async function getAudioStreamUrl(query) {
  try {
    const { stdout } = await runWithFallback(
      query,
      (target, useCookies) => [
        ...buildBaseArgs(useCookies),
        '--no-download',
        '--get-url',
        '--get-title',
        '--get-duration',
        '--get-thumbnail',
        '--format', 'bestaudio[ext=m4a]/bestaudio/best',
        target,
      ],
      30000,
      1024 * 1024
    );

    const lines = stdout.trim().split('\n').map(l => l.trim()).filter(Boolean);

    if (lines.length < 2) {
      throw new Error('Не удалось получить данные от yt-dlp');
    }

    const urlLine = lines.find(l => l.startsWith('http://') || l.startsWith('https://'));
    if (!urlLine) {
      throw new Error('В выводе yt-dlp отсутствует ссылка на поток');
    }

    const otherLines = lines.filter(l => l !== urlLine);
    const title = otherLines[0] || query;
    const durationRaw = otherLines[1] || '0';
    const thumbnailLine = otherLines.find(l => l.startsWith('http') && l !== urlLine) || '';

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
    await runWithFallback(
      query,
      (target, useCookies) => [
        ...buildBaseArgs(useCookies),
        '--extract-audio',
        '--audio-format', 'm4a',
        '--audio-quality', '0',
        '--output', `${outputPath}.%(ext)s`,
        '--embed-thumbnail',
        '--add-metadata',
        target,
      ],
      120000,
      1024 * 1024
    );

    const expectedPath = `${outputPath}.m4a`;
    let actualPath = expectedPath;

    if (!fs.existsSync(actualPath)) {
      const files = fs.readdirSync(tempDir);
      const audioFile = files.find(f => f.startsWith(path.basename(outputPath)));
      if (!audioFile) {
        throw new Error('Файл не был создан после скачивания');
      }
      actualPath = path.join(tempDir, audioFile);
    }

    const stats = fs.statSync(actualPath);
    const duration = await getAudioDuration(actualPath);

    return {
      filePath: actualPath,
      title: path.basename(query),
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
    if (fs.existsSync(filePath)) {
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
