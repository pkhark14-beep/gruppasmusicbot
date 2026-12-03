/**
 * Конфигурация бота — загрузка настроек из переменных окружения
 * Использует dotenv для загрузки .env файла
 */
import dotenv from 'dotenv';
dotenv.config();

/**
 * Проверяет обязательные переменные окружения и выбрасывает ошибку, если их нет
 * @param {string[]} required - Массив обязательных переменных
 */
function checkRequiredEnv(required) {
  const missing = required.filter(key => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Отсутствуют обязательные переменные окружения: ${missing.join(', ')}`);
  }
}

// Обязательные переменные для запуска
const requiredEnv = [
  'BOT_TOKEN',
  'API_ID',
  'API_HASH',
  'SESSION_STRING',
  'TARGET_CHAT_ID',
  'COVER_CHANNEL'
];

// Проверяем наличие всех обязательных переменных
checkRequiredEnv(requiredEnv);

export const config = {
  // Токен обычного бота (Bot API)
  botToken: process.env.BOT_TOKEN,

  // Данные для MTProto API (GramJS)
  apiId: parseInt(process.env.API_ID, 10),
  apiHash: process.env.API_HASH,
  sessionString: process.env.SESSION_STRING,

  // Целевой чат с видеочатом (ID группы)
  targetChatId: BigInt(process.env.TARGET_CHAT_ID),

  // Канал-прикрытие (username или ID), от имени которого заходит юзербот
  coverChannel: process.env.COVER_CHANNEL,

  // Настройки Deezer API
  deezerApiUrl: 'https://api.deezer.com/search',
  searchLimit: 5,

  // Путь к временной папке для скачивания файлов
  tempDir: './temp',

  // Максимальный размер файла для отправки через Bot API (49 МБ)
  maxFileSize: 49 * 1024 * 1024,

  // FFmpeg и yt-dlp настройки
  ffmpegPath: 'ffmpeg',
  ytDlpPath: 'yt-dlp',
};

export default config;