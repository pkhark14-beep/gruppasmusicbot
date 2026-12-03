/**
 * Основной файл запуска Telegram бота + юзербота
 * Объединяет Telegraf (Bot API) и GramJS (MTProto) в одном процессе
 */
import http from 'http';
import { Telegraf, Markup } from 'telegraf';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { config } from './config.js';
import { trackQueue } from './queue.js';
import { searchTracks, formatDuration, formatTrackButton } from './deezer.js';
import { checkTools, getAudioStreamUrl, downloadAudio, cleanupFile } from './ytdlp.js';
import path from 'path';

// ============================================
// Глобальные переменные и инициализация
// ============================================

const userStates = new Map();

let telegramClient = null;
let coverChannelEntity = null;
let userbotReady = false;
let healthServer = null;

function startHealthServer() {
  if (healthServer) return healthServer;

  const port = Number(process.env.PORT) || 3000;
  healthServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('OK');
  });

  healthServer.listen(port, '0.0.0.0', () => {
    console.log(`🌐 HTTP healthcheck сервер слушает порт ${port}`);
  });

  healthServer.on('error', (err) => {
    console.error('⚠️ Ошибка HTTP healthcheck сервера:', err.message);
  });

  return healthServer;
}

async function launchBotWithRetry(botInstance, maxRetries = 5, baseDelayMs = 2500) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await botInstance.launch({ dropPendingUpdates: false });
      console.log('✅ Telegraf бот запущен');
      return true;
    } catch (err) {
      const errCode = err?.code || err?.errno || err?.cause?.code || '';
      const isNetworkTimeout =
        ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(errCode) ||
        /ETIMEDOUT|timeout|network|socket hang up/i.test(err?.message || '');

      console.error(
        `❌ Ошибка запуска бота (попытка ${attempt}/${maxRetries}):`,
        err?.message || err
      );

      if (!isNetworkTimeout || attempt === maxRetries) {
        return false;
      }

      const delay = baseDelayMs * attempt;
      console.log(`⏳ Повторная попытка подключения к Telegram Bot API через ${delay} мс...`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return false;
}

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

    coverChannelEntity = await telegramClient.getEntity(config.coverChannel);
    console.log(
      `✓ Канал-прикрытие: ${coverChannelEntity.title || coverChannelEntity.username || coverChannelEntity.id}`
    );

    trackQueue.setPlayCallback(playTrackInCall);
    trackQueue.setOnQueueChange(() => {
      // Хук для уведомлений при изменении очереди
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

  const query = `${track.artist} - ${track.title}`;
  const streamInfo = await getAudioStreamUrl(query);
  const targetPeer = await telegramClient.getEntity(config.targetChatId);

  const call = await joinGroupCall(targetPeer, coverChannelEntity, streamInfo.url);
  if (!call) {
    throw new Error('Не удалось подключиться к видеочату. Проверьте активный звонок и права.');
  }

  await streamAudioToCall(call, streamInfo.url);
  console.log(`✅ Воспроизведение завершено: ${track.title}`);
}

/**
 * Заглушка подключения к групповому звонку.
 * Полноценный стриминг в Telegram Voice/Video Chat в Node.js требует
 * связки с нативным аудио/видео-движком (например, tgcalls / WebRTC).
 */
async function joinGroupCall(chatPeer, channelPeer, streamUrl) {
  console.log('⚠️ Прямая подача аудиопотока в MTProto-звонок в этом шаблоне не реализована (требуется tgcalls/WebRTC).');
  return { chatPeer, channelPeer, streamUrl };
}

async function streamAudioToCall(_call, _streamUrl) {
  throw new Error(
    'Стриминг в голосовой чат не настроен (нужен движок tgcalls/WebRTC). Используйте кнопку «📥 Скинуть в чат».'
  );
}

// ============================================
// Вспомогательные функции для сообщений
// ============================================

async function updateOrReply(ctx, text, extra = {}) {
  const msg = ctx.callbackQuery?.message;

  if (msg?.photo) {
    try {
      await ctx.editMessageCaption(text, extra);
      return;
    } catch {
      // Если подпись нельзя отредактировать, отправим отдельное сообщение
    }
  } else if (msg?.text) {
    try {
      await ctx.editMessageText(text, extra);
      return;
    } catch {
      // Если текст нельзя отредактировать, отправим отдельное сообщение
    }
  }

  await ctx.reply(text, extra);
}

async function sendAudioWithRetry(ctx, track, downloadResult, maxAttempts = 3) {
  const audioExtra = {
    title: track.title,
    performer: track.artist,
    duration: downloadResult.duration,
    caption: `🎵 ${track.artist} — ${track.title}`,
  };

  if (downloadResult.thumbnail && /^https?:\/\//i.test(downloadResult.thumbnail)) {
    audioExtra.thumbnail = { url: downloadResult.thumbnail };
  }

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await ctx.replyWithAudio(
        { source: downloadResult.filePath, filename: `${track.artist} - ${track.title}.m4a` },
        audioExtra
      );
      return 'audio';
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || err || '');
      const isSocketDrop = /socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network/i.test(msg);

      if (!isSocketDrop || attempt === maxAttempts) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }

  try {
    await ctx.replyWithDocument(
      { source: downloadResult.filePath, filename: `${track.artist} - ${track.title}.m4a` },
      { caption: `🎵 ${track.artist} — ${track.title}` }
    );
    return 'document';
  } catch (docErr) {
    throw docErr || lastError;
  }
}

// ============================================
// Telegraf Bot (Bot API) handlers
// ============================================

const bot = new Telegraf(config.botToken);

bot.use(async (ctx, next) => {
  console.log(
    `📩 ${ctx.from?.username || ctx.from?.id}: ${ctx.message?.text || ctx.callbackQuery?.data || 'action'}`
  );
  await next();
});

bot.start(async (ctx) => {
  await ctx.reply(
    `🎵 *Музыкальный бот*\n\n` +
      `Отправьте название трека или исполнителя для поиска.\n` +
      `Или используйте команду: /play <название>\n\n` +
      `Доступные команды:\n` +
      `• /play <запрос> — поиск и выбор трека\n` +
      `• /queue — показать очередь воспроизведения\n` +
      `• /skip — пропустить текущий трек\n` +
      `• /stop — остановить воспроизведение и очистить очередь`,
    { parse_mode: 'Markdown' }
  );
});

bot.command('play', async (ctx) => {
  const query = ctx.message.text.split(' ').slice(1).join(' ').trim();

  if (!query) {
    await ctx.reply('Укажите название трека: `/play <название>`', { parse_mode: 'Markdown' });
    return;
  }

  await handleSearch(ctx, query);
});

bot.on('text', async (ctx) => {
  if (ctx.chat.type === 'private') {
    await handleSearch(ctx, ctx.message.text.trim());
  }
});

bot.action(/^select:(.+)$/, async (ctx) => {
  const trackId = ctx.match[1];
  await ctx.answerCbQuery();

  const state = userStates.get(ctx.from.id);
  if (!state?.searchResults) {
    await updateOrReply(ctx, 'Результаты поиска устарели. Попробуйте снова.');
    return;
  }

  const track = state.searchResults.find((t) => t.id.toString() === trackId);
  if (!track) {
    await updateOrReply(ctx, 'Трек не найден.');
    return;
  }

  state.selectedTrack = track;
  userStates.set(ctx.from.id, state);

  await showTrackCard(ctx, track);
});

bot.action('action:play_in_call', async (ctx) => {
  await ctx.answerCbQuery();

  const state = userStates.get(ctx.from.id);
  if (!state?.selectedTrack) {
    await ctx.reply('Сначала выберите трек.');
    return;
  }

  const track = state.selectedTrack;
  const queueItem = {
    ...track,
    chatId: ctx.chat.id,
    messageId: ctx.message?.message_id,
    requestedBy: ctx.from.id,
  };

  trackQueue.add(queueItem);
  const queueState = trackQueue.getState();
  const position = queueState.queue.length;

  await updateOrReply(
    ctx,
    `✅ Трек добавлен в очередь:\n` +
      `🎵 ${track.artist} — ${track.title}\n\n` +
      `Позиция в очереди ожидания: ${position}`,
    { parse_mode: 'Markdown' }
  );
});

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
  let downloadedFilePath = null;

  try {
    const downloadResult = await downloadAudio(query, tempPath);
    downloadedFilePath = downloadResult.filePath;

    if (downloadResult.filesize > config.maxFileSize) {
      await ctx.reply('❌ Файл слишком большой (>49 МБ). Не могу отправить через бота.');
      return;
    }

    const mode = await sendAudioWithRetry(ctx, track, downloadResult, 3);
    await ctx.answerCbQuery(mode === 'document' ? '✅ Файл отправлен!' : '✅ Аудио отправлено!');
  } catch (error) {
    console.error('Ошибка отправки аудио:', error.message);
    await ctx.reply(`❌ Ошибка: ${error.message}`);
  } finally {
    if (downloadedFilePath) {
      cleanupFile(downloadedFilePath);
    }
    cleanupFile(`${tempPath}.m4a`);
    cleanupFile(tempPath);
  }
});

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

bot.command('skip', async (ctx) => {
  const skipped = trackQueue.skip();
  if (skipped) {
    await ctx.reply('⏭ Трек пропущен. Воспроизводится следующий.');
  } else {
    await ctx.reply('Нечего пропускать — очередь пуста.');
  }
});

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

    userStates.set(ctx.from.id, { searchResults: tracks });

    const buttons = tracks.map((track) =>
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
  startHealthServer();

  const tools = await checkTools();
  if (!tools.ffmpeg || !tools.ytDlp) {
    console.error('❌ Не все необходимые инструменты установлены:');
    tools.errors.forEach((e) => console.error(`  - ${e}`));
    console.error('\nУстановите ffmpeg и yt-dlp перед запуском.');
    process.exit(1);
  }

  await initUserbot();

  const launched = await launchBotWithRetry(bot);
  if (!launched) {
    console.error('❌ Не удалось запустить Telegraf бота после нескольких попыток.');
  }

  const shutdown = (signal) => {
    console.log(`\n🛑 Получен ${signal}, завершение работы...`);
    try {
      bot.stop(signal);
    } catch {}
    if (telegramClient) {
      telegramClient.disconnect();
    }
    if (healthServer) {
      healthServer.close();
    }
    process.exit(0);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(console.error);
