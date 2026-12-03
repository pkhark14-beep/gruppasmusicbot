/**
 * Скрипт для генерации StringSession GramJS
 * Запускается ЛОКАЛЬНО на вашем компьютере для создания сессии юзербота
 *
 * Использование:
 *   node src/make-session.js
 *
 * Скрипт запросит:
 *   - API_ID (получить на my.telegram.org)
 *   - API_HASH (получить на my.telegram.org)
 *   - Номер телефона (в международном формате, например +79001234567)
 *   - Код из Telegram (придет в приложении Telegram или по SMS)
 *
 * Результат:
 *   - Выводит StringSession в консоль
 *   - Сохраняет в файл session.txt
 *   - Можно скопировать в .env как SESSION_STRING
 */

import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { Api } from 'telegram';
import readline from 'readline/promises';
import { stdin, stdout } from 'process';
import fs from 'fs';
import dotenv from 'dotenv';

// Загружаем существующий .env если есть
dotenv.config();

const rl = readline.createInterface({ input: stdin, output: stdout });

async function ask(question) {
  const answer = await rl.question(question);
  return answer.trim();
}

async function main() {
  console.log('═══════════════════════════════════════════════════════');
  console.log('  Генератор StringSession для GramJS (Telegram Userbot)');
  console.log('═══════════════════════════════════════════════════════\n');

  console.log('📋 Вам понадобятся:');
  console.log('   1. API_ID и API_HASH — получить на https://my.telegram.org');
  console.log('      (раздел "API development tools")');
  console.log('   2. Номер телефона в международном формате (например +79001234567)');
  console.log('   3. Код подтверждения из Telegram\n');

  // API_ID
  let apiId = process.env.API_ID;
  if (!apiId) {
    apiId = await ask('Введите API_ID: ');
  } else {
    console.log(`API_ID загружен из .env: ${apiId}`);
  }

  // API_HASH
  let apiHash = process.env.API_HASH;
  if (!apiHash) {
    apiHash = await ask('Введите API_HASH: ');
  } else {
    console.log('API_HASH загружен из .env');
  }

  // Валидация
  const apiIdNum = parseInt(apiId, 10);
  if (isNaN(apiIdNum) || apiIdNum <= 0) {
    console.error('❌ API_ID должен быть положительным числом');
    process.exit(1);
  }

  if (!apiHash || apiHash.length < 10) {
    console.error('❌ API_HASH слишком короткий или пустой');
    process.exit(1);
  }

  console.log('\n🔄 Подключение к Telegram...');

  // Создаем клиент с пустой сессией
  const stringSession = new StringSession('');
  const client = new TelegramClient(stringSession, apiIdNum, apiHash, {
    connectionRetries: 5,
  });

  try {
    await client.connect();
    console.log('✓ Подключено к Telegram серверам');

    // Запрашиваем номер телефона
    let phone = process.env.PHONE_NUMBER;
    if (!phone) {
      phone = await ask('Введите номер телефона (например +79001234567): ');
    }

    // Отправляем код
    console.log('\n📤 Отправка кода подтверждения...');
    await client.invoke(
      new Api.auth.SendCode({
        phoneNumber: phone,
        apiId: apiIdNum,
        apiHash: apiHash,
        settings: new Api.CodeSettings({}),
      })
    );

    console.log('✓ Код отправлен. Проверьте Telegram (или SMS).');

    // Запрашиваем код
    const code = await ask('Введите код подтверждения: ');

    if (!code || code.length < 5) {
      console.error('❌ Код должен содержать минимум 5 цифр');
      await client.disconnect();
      process.exit(1);
    }

    // Входим
    console.log('\n🔄 Вход в аккаунт...');
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: phone,
        phoneCodeHash: '', // будет заполнено автоматически
        phoneCode: code,
      })
    ).catch(async (error) => {
      // Если нужна 2FA
      if (error.errorMessage === 'SESSION_PASSWORD_NEEDED') {
        const password = await ask('Включена 2FA. Введите пароль: ');
        await client.invoke(
          new Api.auth.CheckPassword({
            password: Buffer.from(password, 'utf-8'),
          })
        );
      } else {
        throw error;
      }
    });

    console.log('✅ Успешный вход!');

    // Получаем строку сессии
    const sessionString = stringSession.save();
    console.log('\n═══════════════════════════════════════════════════════');
    console.log('🎉 StringSession сгенерирована успешно!\n');
    console.log('Скопируйте эту строку и добавьте в .env как SESSION_STRING:');
    console.log('─'.repeat(60));
    console.log(sessionString);
    console.log('─'.repeat(60));

    // Сохраняем в файл
    fs.writeFileSync('session.txt', sessionString);
    console.log('\n💾 Сессия сохранена в файл: session.txt');

    // Предлагаем обновить .env
    const updateEnv = await ask('\nОбновить .env файл? (y/N): ');
    if (updateEnv.toLowerCase() === 'y') {
      let envContent = '';
      if (fs.existsSync('.env')) {
        envContent = fs.readFileSync('.env', 'utf-8');
      }

      // Обновляем или добавляем SESSION_STRING
      const lines = envContent.split('\n').filter(l => l.trim() && !l.startsWith('SESSION_STRING='));
      lines.push(`SESSION_STRING=${sessionString}`);
      fs.writeFileSync('.env', lines.join('\n') + '\n');
      console.log('✅ .env файл обновлен');
    }

    // Показываем информацию об аккаунте
    const me = await client.getMe();
    console.log('\n👤 Информация об аккаунте:');
    console.log(`   ID: ${me.id}`);
    console.log(`   Имя: ${me.firstName} ${me.lastName || ''}`);
    console.log(`   Username: @${me.username || 'нет'}`);
    console.log(`   Телефон: ${me.phone || 'скрыт'}`);

  } catch (error) {
    console.error('\n❌ Ошибка:', error.message);
    if (error.stack) {
      console.error(error.stack);
    }
  } finally {
    await client.disconnect();
    rl.close();
    console.log('\n👋 Готово. Сессия готова к использованию на хостинге.');
  }
}

main().catch(console.error);