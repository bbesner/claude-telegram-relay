const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { startVoiceApprovals } = require('../lib/voice-approvals');

test('the relay delivers notices and forwards decisions only from the chosen private chat', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'telegram-voice-'));
  const socketPath = path.join(dir, 'relay.sock');
  const requests = [];
  const button = 'voice:allow:' + 't'.repeat(24);
  const notice = { id: 'a'.repeat(32), state: 'pending', text: 'Approve this chat?', reply_markup: {
    inline_keyboard: [[{ text: 'Approve', callback_data: button }]],
  } };
  let sentAttempts = 0;
  const server = net.createServer(socket => {
    socket.once('data', raw => {
      const packet = JSON.parse(raw);
      requests.push(packet);
      if (packet.action === 'sent' && ++sentAttempts === 1) return socket.end();
      const result = packet.action === 'decide' ? 'Approved.' : packet.action === 'next' && !sentAttempts ? notice : null;
      socket.end(JSON.stringify({ ok: true, result }) + '\n');
    });
  });
  await new Promise(resolve => server.listen(socketPath, resolve));
  t.after(async () => {
    relay.stop();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const calls = [];
  const bot = {
    async sendMessage(...args) { calls.push(['send', ...args]); },
    async answerCallbackQuery(...args) { calls.push(['answer', ...args]); },
    async editMessageReplyMarkup(...args) { calls.push(['edit', ...args]); },
  };
  const relay = startVoiceApprovals(bot, { socketPath, owner: '321', isAuthorized: id => id === '321', interval: 10 });
  const end = Date.now() + 1500;
  while (sentAttempts < 2 && Date.now() < end) await delay(10);
  assert.equal(sentAttempts, 2);
  assert.deepEqual(calls.filter(([method]) => method === 'send'), [
    ['send', '321', notice.text, { reply_markup: notice.reply_markup, disable_web_page_preview: true }],
  ]);
  const query = { data: button, id: 'callback', from: { id: 321 },
    message: { message_id: 5, chat: { id: 321, type: 'private' } } };
  assert.equal(await relay.handle({ ...query, data: 'existing-action' }), false);
  assert.equal(await relay.handle({ ...query, from: { id: 322 } }), true);
  assert.equal(await relay.handle({ ...query, message: { chat: { id: -321, type: 'group' } } }), true);
  assert.equal(await relay.handle({ ...query, message: undefined, inline_message_id: 'inline' }), true);
  assert.deepEqual(calls.at(-1), ['answer', 'callback', { text: 'Open the bot’s private chat to approve.' }]);
  assert.equal(requests.filter(packet => packet.action === 'decide').length, 0);
  assert.equal(await relay.handle(query), true);
  assert.deepEqual(requests.filter(packet => packet.action === 'decide'), [{ action: 'decide', user_id: '321', button }]);
  assert.deepEqual(calls.slice(-2), [
    ['answer', 'callback', { text: 'Approved.' }],
    ['edit', { inline_keyboard: [] }, { chat_id: 321, message_id: 5 }],
  ]);
});
