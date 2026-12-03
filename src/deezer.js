/**
 * Модуль поиска музыки через Deezer API
 */
import axios from 'axios';
import { config } from './config.js';

/**
 * Ищет треки через Deezer API
 * @param {string} query - Поисковый запрос
 * @param {number} limit - Лимит результатов (по умолчанию 5)
 * @returns {Promise<Array>} Массив треков
 */
export async function searchTracks(query, limit = config.searchLimit) {
  try {
    const response = await axios.get(config.deezerApiUrl, {
      params: { q: query, limit },
      timeout: 10000,
    });

    if (!response.data?.data?.length) {
      return [];
    }

    return response.data.data.map(track => ({
      id: track.id,
      title: track.title,
      artist: track.artist?.name || 'Unknown Artist',
      album: track.album?.title || 'Unknown Album',
      albumCover: track.album?.cover_medium || track.album?.cover_big || '',
      duration: track.duration || 0,
      previewUrl: track.preview || '',
      link: track.link || '',
    }));
  } catch (error) {
    console.error('Ошибка поиска Deezer:', error.message);
    throw new Error(`Ошибка поиска музыки: ${error.message}`);
  }
}

/**
 * Форматирует длительность в MM:SS
 * @param {number} seconds - Длительность в секундах
 * @returns {string}
 */
export function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Создает текст кнопки для инлайн-клавиатуры
 * @param {Object} track - Объект трека
 * @returns {string}
 */
export function formatTrackButton(track) {
  return `${track.artist} — ${track.title} (${formatDuration(track.duration)})`;
}