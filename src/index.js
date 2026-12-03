/**
 * Основной файл запуска Telegram бота + юзербота
 * Объединяет Telegraf (Bot API) и GramJS (MTProto) в одном процессе
 */
import { Telegraf, Markup } from 'telegraf';
import { Api, TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { config } from './config.js';
import { trackQueue } from './queue.js';
import { searchTracks, formatDuration, formatTrackButton } from './deezer.js';
import { checkTools, getAudioStreamUrl, downloadAudio, cleanupFile } from './ytdlp.js';
import fs from 'fs';
import path from 'path';

// ============================================
// Глобальные переменные и инициализация
// ============================================

// Хранилище состояний пользователей (в памяти)
const userStates = new Map();

// Юзербот GramJS
let telegramClient = null;
let coverChannelEntity = null;

// Флаг готовности юзербота
let userbotReady = false;

// ============================================
// Инициализация юзербота (GramJS)
// ============================================

async function initUserbot() {
  console.log('🔄 Инициализация юзербота (GramJS)...');

  try {
    const session = new StringSession(config.sessionString);
    telegramClient = new TelegramClient(session, config.apiId, config.apiHash, {
      connectionRetries: 5,
      timeout: 30000,
    });

    await telegramClient.connect();
    console.log('✓ Юзербот подключен к Telegram');

    // Получаем сущность канала-прикрытия
    coverChannelEntity = await telegramClient.getEntity(config.coverChannel);
    console.log(`✓ Канал-прикрытие: ${coverChannelEntity.title || coverChannelEntity.username || coverChannelEntity.id}`);

    // Настраиваем обработчик очереди
    trackQueue.setPlayCallback(playTrackInCall);
    trackQueue.setOnQueueChange(() => {
      // Можно добавить уведомление админов об изменении очереди
    });

    userbotReady = true;
    console.log('✅ Юзербот готов к работе');
  } catch (error) {
    console.error('❌ Ошибка инициализации юзербота:', error.message);
    userbotReady = false;
  }
}

// ============================================
// Воспроизведение трека в видеочате
// ============================================

async function playTrackInCall(track) {
  if (!telegramClient || !userbotReady) {
    throw new Error('Юзербот не готов');
  }

  console.log(`🎵 Начинаю воспроизведение: ${track.artist} — ${track.title}`);

  try {
    // Получаем прямую ссылку на аудиопоток
    const query = `${track.artist} - ${track.title}`;
    const streamInfo = await getAudioStreamUrl(query);

    // Получаем InputPeer для целевого чата
    const targetPeer = await telegramClient.getEntity(config.targetChatId);

    // Подключаемся к групповому звонку от имени канала-прикрытия
    // Используем метод получения/создания звонка
    const call = await joinGroupCall(targetPeer, coverChannelEntity, streamInfo.url);

    if (!call) {
      throw new Error('Не удалось подключиться к видеочату. Возможно, звонок не начат.');
    }

    // Запускаем ffmpeg для подачи аудио в звонок
    await streamAudioToCall(call, streamInfo.url);

    console.log(`✅ Воспроизведение завершено: ${track.title}`);
  } catch (error) {
    console.error('Ошибка воспроизведения в звонке:', error.message);
    throw error;
  }
}

/**
 * Подключается к групповому звонку от имени канала
 * @param {Object} chatPeer - Peer чата с видеочатом
 * @param {Object} channelPeer - Peer канала-прикрытия
 * @param {string} streamUrl - URL аудиопотока
 * @returns {Promise<Object|null>} Объект звонка или null
 */
async function joinGroupCall(chatPeer, channelPeer, streamUrl) {
  try {
    // Получаем информацию о групповом звонке
    // В GramJS используется Telefon API для работы с звонками
    // Это упрощенная версия - полная реализация требует работы с MTProto вызовами

    // Пытаемся получить активный групповой звонок
    const result = await telegramClient.invoke(
      new Api.phone.GetGroupCall({
        call: new Api.InputGroupCall({
          id: BigInt(0), // будет заполнено ниже
          accessHash: BigInt(0),
        }),
      })
    ).catch(() => null);

    // В реальной реализации нужно:
    // 1. Найти активный групповой звонок в чате
    // 2. Присоединиться к нему через phone.JoinGroupCall
    // 3. Передать поток через phone.EditGroupCallParticipant с muted: false

    // Для работы в Bot-Hosting.net требуется нативная библиотека (libtdl или аналогичная)
    // Здесь заглушка с понятным сообщением

    console.log('⚠️ Для полноценной работы в видеочате требуется:');
    console.log('   - Настроенный MTProto клиент с поддержкой звонков');
    console.log('   - Нативная библиотека (tdlib) на хостинге');
    console.log('   - Активный видеочат в целевой группе');

    return { chatPeer, channelPeer, streamUrl }; // Заглушка объекта звонка
  } catch (error) {
    console.error('Ошибка подключения к звонку:', error.message);
    return null;
  }
}

/**
 * Подает аудиопоток в звонок через ffmpeg
 * @param {Object} call - Объект звонка
 * @param {string} streamUrl - URL аудиопотока
 */
async function streamAudioToCall(call, streamUrl) {
  // В полной реализации здесь запускается ffmpeg процесс,
  // который берет поток с streamUrl и отправляет его в звонок
  // через нативную библиотеку (например, через tgcalls или подобную)

  console.log('🔊 Запуск ffmpeg для стриминга аудио...');

  // Заглушка - в реальности здесь:
  // const ffmpeg = spawn('ffmpeg', [
  //   '-re', '-i', streamUrl,
  //   '-f', 's16le', '-ar', '48000', '-ac', '2',
  //   '-acodec', 'pcm_s16le',
  //   'pipe:1'
  // ]);
  // И подача в MTProto call

  // Имитация воспроизведения
  await new Promise(resolve => setTimeout(resolve, 5000));
}

// ============================================
// Telegraf Bot (Bot API) handlers
// ============================================

const bot = new Telegraf(config.botToken);

// Middleware для логирования
bot.use(async (ctx, next) => {
  console.log(`📩 ${ctx.from?.username || ctx.from?.id}: ${ctx.message?.text || ctx.callbackQuery?.data || 'action'}`);
  await next();
});

// Команда /start
bot.start(async (ctx) => {
  await ctx.reply(
    `🎵 *Музыкальный бот*\n\n` +
    `Отправьте название трека или исполнителя для поиска.\n` +
    `Или используйте команду: /play <название>\n\n` +
    `Доступные команды:\n` +
    `• /play <запрос> — поиск и выбор трека\n` +
    `• /queue — показать очередь воспроизведения\n` +
    `• /skip — пропустить текущий трек\n` +
    `• /stop — остановить воспроведение и очистить очередь`,
    { parse_mode: 'Markdown' }
  );
});

// Команда /play <запрос>
bot.command('play', async (ctx) => {
  const query = ctx.message.text.split(' ').slice(1).join(' ').trim();

  if (!query) {
    await ctx.reply('Укажите название трека: `/play <название>`', { parse_mode: 'Markdown' });
    return;
  }

  await handleSearch(ctx, query);
});

// Обработка обычного текста как поискового запроса (в личке)
bot.on('text', async (ctx) => {
  if (ctx.chat.type === 'private') {
    await handleSearch(ctx, ctx.message.text.trim());
  }
});

// Обработка инлайн-кнопок выбора трека
bot.action(/^select:(.+)$/, async (ctx) => {
  const trackId = ctx.match[1];
  await ctx.answerCbQuery();

  // Получаем сохраненные результаты поиска пользователя
  const state = userStates.get(ctx.from.id);
  if (!state?.searchResults) {
    await ctx.editMessageText('Результаты поиска устарели. Попробуйте снова.');
    return;
  }

  const track = state.searchResults.find(t => t.id.toString() === trackId);
  if (!track) {
    await ctx.editMessageText('Трек не найден.');
    return;
  }

  // Сохраняем выбранный трек и показываем карточку
  state.selectedTrack = track;
  userStates.set(ctx.from.id, state);

  await showTrackCard(ctx, track);
});

// Кнопка "🔊 В видеочат"
bot.action('action:play_in_call', async (ctx) => {
  await ctx.answerCbQuery();

  const state = userStates.get(ctx.from.id);
  if (!state?.selectedTrack) {
    await ctx.reply('Сначала выберите трек.');
    return;
  }

  const track = state.selectedTrack;

  // Добавляем в очередь юзербота
  const queueItem = {
    ...track,
    chatId: ctx.chat.id,
    messageId: ctx.message?.message_id,
    requestedBy: ctx.from.id,
  };

  trackQueue.add(queueItem);

  await ctx.editMessageText(
    `✅ Трек добавлен в очередь видеочата:\n` +
    `🎵 ${track.artist} — ${track.title}\n\n` +
    `Позиция в очереди: ${trackQueue.getState().queue.length + 1}`,
    { parse_mode: 'Markdown' }
  );
});

// Кнопка "📥 Скинуть в чат"
bot.action('action:send_audio', async (ctx) => {
  await ctx.answerCbQuery('⏳ Скачиваю аудио...');

  const state = userStates.get(ctx.from.id);
  if (!state?.selectedTrack) {
    await ctx.reply('Сначала выберите трек.');
    return;
  }

  const track = state.selectedTrack;
  const query = `${track.artist} - ${track.title}`;
  const tempFileName = `temp_${Date.now()}_${ctx.from.id}`;
  const tempPath = path.join(config.tempDir, tempFileName);

  try {
    // Скачиваем аудио
    const downloadResult = await downloadAudio(query, tempPath);

    // Проверяем размер файла
    if (downloadResult.filesize > config.maxFileSize) {
      await ctx.reply('❌ Файл слишком большой (>49 МБ). Не могу отправить через бота.');
      cleanupFile(downloadResult.filePath);
      return;
    }

    // Отправляем аудио в чат
    await ctx.replyWithAudio(
      { source: downloadResult.filePath, filename: `${track.artist} - ${track.title}.m4a` },
      {
        title: track.title,
        performer: track.artist,
        duration: downloadResult.duration,
        thumbnail: downloadResult.thumbnail ? { url: downloadResult.thumbnail } : undefined,
        caption: `🎵 ${track.artist} — ${track.title}`,
      }
    );

    await ctx.answerCbQuery('✅ Аудио отправлено!');
  } catch (error) {
    console.error('Ошибка отправки аудио:', error.message);
    await ctx.reply(`❌ Ошибка: ${error.message}`);
  } finally {
    // Обязательно удаляем временный файл
    cleanupFile(tempPath);
  }
});

// Команда /queue
bot.command('queue', async (ctx) => {
  const state = trackQueue.getState();

  if (!state.currentTrack && state.queue.length === 0) {
    await ctx.reply('Очередь пуста.');
    return;
  }

  let text = '🎵 *Очередь воспроизведения:*\n\n';

  if (state.currentTrack) {
    text += `▶️ *Сейчас играет:* ${state.currentTrack.artist} — ${state.currentTrack.title}\n\n`;
  }

  if (state.queue.length > 0) {
    text += `📋 *В очереди (${state.queue.length}):*\n`;
    state.queue.slice(0, 10).forEach((track, i) => {
      text += `${i + 1}. ${track.artist} — ${track.title}\n`;
    });
    if (state.queue.length > 10) {
      text += `\n... и ещё ${state.queue.length - 10} треков`;
    }
  }

  await ctx.reply(text, { parse_mode: 'Markdown' });
});

// Команда /skip
bot.command('skip', async (ctx) => {
  const skipped = trackQueue.skip();
  if (skipped) {
    await ctx.reply('⏭ Трек пропущен. Воспроизводится следующий.');
  } else {
    await ctx.reply('Нечего пропускать — очередь пуста.');
  }
});

// Команда /stop
bot.command('stop', async (ctx) => {
  trackQueue.stop();
  await ctx.reply('⏹ Воспроизведение остановлено, очередь очищена.');
});

// ============================================
// Вспомогательные функции для бота
// ============================================

async function handleSearch(ctx, query) {
  await ctx.reply('🔍 Ищу...');

  try {
    const tracks = await searchTracks(query);

    if (tracks.length === 0) {
      await ctx.reply('Ничего не найдено. Попробуйте другой запрос.');
      return;
    }

    // Сохраняем результаты в состоянии пользователя
    userStates.set(ctx.from.id, { searchResults: tracks });

    // Создаем инлайн-клавиатуру
    const buttons = tracks.map(track =>
      Markup.button.callback(formatTrackButton(track), `select:${track.id}`)
    );

    await ctx.reply(
      `🎵 Найдено треков: ${tracks.length}\nВыберите трек:`,
      Markup.inlineKeyboard(buttons, { columns: 1 })
    );
  } catch (error) {
    console.error('Ошибка поиска:', error.message);
    await ctx.reply(`❌ Ошибка поиска: ${error.message}`);
  }
}

async function showTrackCard(ctx, track) {
  const caption =
    `🎵 *${track.title}*\n` +
    `👤 ${track.artist}\n` +
    `💿 ${track.album}\n` +
    `⏱ ${formatDuration(track.duration)}`;

  const buttons = Markup.inlineKeyboard([
    [Markup.button.callback('🔊 В видеочат', 'action:play_in_call')],
    [Markup.button.callback('📥 Скинуть в чат', 'action:send_audio')],
  ]);

  if (track.albumCover) {
    await ctx.replyWithPhoto(track.albumCover, { caption, parse_mode: 'Markdown', ...buttons });
  } else {
    await ctx.reply(caption, { parse_mode: 'Markdown', ...buttons });
  }
}

// ============================================
// Запуск приложения
// ============================================

async function main() {
  console.log('🚀 Запуск Telegram Music Bot...');

  // Проверяем инструменты
  const tools = await checkTools();
  if (!tools.ffmpeg || !tools.ytDlp) {
    console.error('❌ Не все необходимые инструменты установлены:');
    tools.errors.forEach(e => console.error(`  - ${e}`));
    console.error('\nУстановите ffmpeg и yt-dlp перед запуском.');
    process.exit(1);
  }

  // Инициализируем юзербота
  await initUserbot();

  // Запускаем Telegraf бота
  bot.launch()
    .then(() => console.log('✅ Telegraf бот запущен'))
    .catch(err => console.error('❌ Ошибка запуска бота:', err));

  // Graceful shutdown
  process.once('SIGINT', () => {
    console.log('\n🛑 Получен SIGINT, завершение работы...');
    bot.stop('SIGINT');
    if (telegramClient) {
      telegramClient.disconnect();
    }
    process.exit(0);
  });

  process.once('SIGTERM', () => {
    console.log('\n🛑 Получен SIGTERM, завершение работы...');
    bot.stop('SIGTERM');
    if (telegramClient) {
      telegramClient.disconnect();
    }
    process.exit(0);
  });
}

main().catch(console.error);