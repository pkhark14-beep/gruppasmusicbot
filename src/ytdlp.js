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

/**
 * Проверяет доступность ffmpeg и yt-dlp в системе
 * @returns {Promise<Object>} Результат проверки { ffmpeg: boolean, ytDlp: boolean, errors: string[] }
 */
export async function checkTools() {
  const errors = [];
  let ffmpeg = false;
  let ytDlp = false;

  // Проверка ffmpeg
  try {
    await execFileAsync(config.ffmpegPath, ['-version'], { timeout: 5000 });
    ffmpeg = true;
    console.log('✓ ffmpeg найден');
  } catch (error) {
    errors.push('ffmpeg не найден в PATH. Установите ffmpeg: https://ffmpeg.org/download.html');
    console.error('✗ ffmpeg не найден:', error.message);
  }

  // Проверка yt-dlp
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
    // yt-dlp с параметрами для получения прямой ссылки на лучший аудио формат
    const args = [
      '--no-download',
      '--get-url',
      '--get-title',
      '--get-duration',
      '--get-thumbnail',
      '--format', 'bestaudio[ext=m4a]/bestaudio/best',
      '--no-playlist',
      `ytsearch1:"${query}"`,
    ];

    const { stdout } = await execFileAsync(config.ytDlpPath, args, {
      timeout: 30000,
      maxBuffer: 1024 * 1024
    });

    const lines = stdout.trim().split('\n').filter(l => l.trim());

    if (lines.length < 4) {
      throw new Error('Не удалось получить данные от yt-dlp');
    }

    return {
      url: lines[0].trim(),
      title: lines[1].trim(),
      duration: parseInt(lines[2].trim(), 10) || 0,
      thumbnail: lines[3].trim(),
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
  // Создаем временную папку если не существует
  const tempDir = path.dirname(outputPath);
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  try {
    const args = [
      '--extract-audio',
      '--audio-format', 'm4a',
      '--audio-quality', '0', // лучшее качество
      '--output', `${outputPath}.%(ext)s`,
      '--no-playlist',
      '--embed-thumbnail',
      '--add-metadata',
      `ytsearch1:"${query}"`,
    ];

    const { stdout } = await execFileAsync(config.ytDlpPath, args, {
      timeout: 120000,
      maxBuffer: 1024 * 1024
    });

    // Ищем созданный файл
    const finalPath = `${outputPath}.m4a`;
    if (!fs.existsSync(finalPath)) {
      // Пробуем найти файл с любым расширением
      const files = fs.readdirSync(tempDir);
      const audioFile = files.find(f => f.startsWith(path.basename(outputPath)));
      if (audioFile) {
        return finalPath; // вернем ожидаемый путь
      }
      throw new Error('Файл не был создан после скачивания');
    }

    const stats = fs.statSync(finalPath);

    // Получаем метаданные
    const infoArgs = [
      '--no-download',
      '--get-title',
      '--get-duration',
      '--get-thumbnail',
      `ytsearch1:"${query}"`,
    ];
    const { stdout: infoOut } = await execFileAsync(config.ytDlpPath, infoArgs, { timeout: 15000 });
    const infoLines = infoOut.trim().split('\n').filter(l => l.trim());

    return {
      filePath: finalPath,
      title: infoLines[0]?.trim() || 'Unknown',
      duration: parseInt(infoLines[1]?.trim() || '0', 10),
      thumbnail: infoLines[2]?.trim() || '',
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