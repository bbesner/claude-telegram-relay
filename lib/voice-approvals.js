const net = require('node:net');
const log = require('./logger');

function requestApproval(socketPath, message) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(4000, () => socket.destroy(new Error('Approval service timed out')));
    socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify(message) + '\n'));
    socket.on('data', chunk => {
      response += chunk;
      if (response.length > 8192) socket.destroy(new Error('Oversized approval response'));
    });
    socket.on('end', () => {
      try {
        const packet = JSON.parse(response);
        if (packet.ok !== true) throw new Error('Approval service refused request');
        resolve(packet.result);
      } catch (error) {
        reject(error);
      }
    });
  });
}

function startVoiceApprovals(bot, { socketPath, owner, isAuthorized, interval = 2000 }) {
  if (!socketPath) return null;
  if (!socketPath.startsWith('/') || !/^[1-9][0-9]{0,15}$/.test(owner || '') ||
      Number(owner) >= 2 ** 52 || !isAuthorized(owner)) {
    log.warn('Voice approval integration disabled by invalid configuration');
    return null;
  }
  const request = (action, data) => requestApproval(socketPath, { action, user_id: owner, ...data });
  let sent = null;
  let unavailable = false;
  let running = false;
  async function poll() {
    if (running) return;
    running = true;
    try {
      if (!sent) {
        const notice = await request('next');
        if (notice) {
          const { id, state, text, reply_markup } = notice;
          await bot.sendMessage(owner, text, { reply_markup, disable_web_page_preview: true });
          sent = { id, state };
        }
      }
      if (sent) {
        await request('sent', sent);
        sent = null;
      }
      unavailable = false;
    } catch {
      if (!unavailable) log.warn('Voice approval notification could not be delivered');
      unavailable = true;
    } finally {
      running = false;
    }
  }

  async function handle(query) {
    const button = query.data;
    if (typeof button !== 'string' || !button.startsWith('voice:')) return false;
    const chat = query.message?.chat;
    if (String(query.from?.id) !== owner || !/^voice:(allow|deny):[A-Za-z0-9_-]{24}$/.test(button)) {
      await bot.answerCallbackQuery(query.id).catch(() => {});
      return true;
    }
    if (chat?.type !== 'private' || String(chat.id) !== owner) {
      log.warn('Voice approval callback did not identify the owner’s private chat');
      await bot.answerCallbackQuery(query.id, { text: 'Open the bot’s private chat to approve.' }).catch(() => {});
      return true;
    }
    let result;
    try {
      result = await request('decide', { button });
    } catch {
      log.warn('Voice approval callback could not reach the pilot');
      await bot.answerCallbackQuery(query.id, { text: 'Approval service unavailable. Try again.' }).catch(() => {});
      return true;
    }
    log.info('Voice approval callback processed');
    await bot.answerCallbackQuery(query.id, { text: result }).catch(() => {});
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, {
      chat_id: chat.id,
      message_id: query.message.message_id,
    }).catch(() => {});
    return true;
  }

  const timer = setInterval(poll, interval);
  timer.unref();
  return { handle, stop: () => clearInterval(timer) };
}

module.exports = { startVoiceApprovals };
