/**
 * Очередь задач для юзербота
 * Управляет воспроизведением треков в видеочате по очереди
 */

export class TrackQueue {
  constructor() {
    this.queue = [];
    this.currentTrack = null;
    this.isPlaying = false;
    this.playCallback = null;
    this.onQueueChange = null;
  }

  /**
   * Устанавливает callback для воспроизведения следующего трека
   * @param {Function} callback - функция(track) для запуска воспроизведения
   */
  setPlayCallback(callback) {
    this.playCallback = callback;
  }

  /**
   * Устанавливает callback при изменении очереди
   * @param {Function} callback - функция(queue) для уведомления об изменении
   */
  setOnQueueChange(callback) {
    this.onQueueChange = callback;
  }

  /**
   * Добавляет трек в очередь
   * @param {Object} track - объект трека { title, artist, duration, url, thumbnail, chatId, messageId }
   */
  add(track) {
    this.queue.push(track);
    this.notifyChange();

    // Если ничего не играет, начинаем воспроизведение
    if (!this.isPlaying && this.playCallback) {
      this.playNext();
    }
  }

  /**
   * Воспроизводит следующий трек из очереди
   */
  async playNext() {
    if (this.queue.length === 0) {
      this.isPlaying = false;
      this.currentTrack = null;
      this.notifyChange();
      return;
    }

    this.isPlaying = true;
    this.currentTrack = this.queue.shift();
    this.notifyChange();

    if (this.playCallback) {
      try {
        await this.playCallback(this.currentTrack);
      } catch (error) {
        console.error('Ошибка воспроизведения трека:', error);
        // Пытаемся играть следующий трек при ошибке
        this.playNext();
      }
    }
  }

  /**
   * Пропускает текущий трек
   */
  skip() {
    if (this.isPlaying) {
      this.isPlaying = false;
      this.playNext();
      return true;
    }
    return false;
  }

  /**
   * Останавливает воспроизведение и очищает очередь
   */
  stop() {
    this.queue = [];
    this.isPlaying = false;
    this.currentTrack = null;
    this.notifyChange();
  }

  /**
   * Возвращает текущее состояние очереди
   * @returns {Object} { currentTrack, queue, isPlaying }
   */
  getState() {
    return {
      currentTrack: this.currentTrack,
      queue: [...this.queue],
      isPlaying: this.isPlaying,
    };
  }

  /**
   * Уведомляет об изменении очереди
   */
  notifyChange() {
    if (this.onQueueChange) {
      this.onQueueChange(this.getState());
    }
  }
}

// Экспортируем единственный экземпляр очереди (singleton)
export const trackQueue = new TrackQueue();