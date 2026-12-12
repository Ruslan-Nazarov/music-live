import { element, invoke, show } from './client.js';

const commandButtons = [...document.querySelectorAll('[data-command]')];
const player = { value: null, connected: false, pending: false, timer: null };
const chat = { connected: false, busy: false, sending: false, version: -1, timer: null };
let visibleView = 'player';

function formatTime(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function updatePlayerButtons() {
  const track = player.value;
  const canControl = Boolean(track?.id && !track.restricted && player.connected && !player.pending);
  for (const button of commandButtons) {
    button.disabled = !canControl || track.blocked[button.dataset.command] === true;
  }
  element('seek').disabled = !canControl || !track.duration || track.blocked.seek;
  element('volume').disabled = !canControl || track.volume === null;
  element('refresh').disabled = player.pending;
  element('follow').disabled = !player.connected;
  element('art').disabled = !track?.cover;
}

function updateCover() {
  const image = element('cover');
  const requested = element('art').getAttribute('aria-pressed') === 'true';
  const source = requested ? player.value?.cover : '';
  if (!source) {
    image.hidden = true;
    image.removeAttribute('src');
  } else if (image.getAttribute('src') !== source) {
    image.hidden = true;
    image.src = source;
  }
}

function renderPlayback(track) {
  player.value = track;
  const title = element('track-name');
  title.textContent = track?.title || 'Нет активного воспроизведения';
  if (track?.link) title.href = track.link;
  else title.removeAttribute('href');
  for (const field of ['artist', 'album', 'device']) show(field, track?.[field]);

  const active = track?.playing === true;
  show('play', active ? '⏸' : '▶');
  element('play').setAttribute('aria-label', active ? 'Пауза' : 'Воспроизвести');
  element('shuffle').setAttribute('aria-pressed', String(track?.shuffle === true));
  const repeat = { off: 'выкл.', context: 'список', track: 'трек' };
  show('repeat', track ? 'Повтор: ' + repeat[track.repeat] : 'Повтор');
  show('elapsed', formatTime(track?.position ?? 0));
  show('duration', formatTime(track?.duration ?? 0));
  element('seek').max = track?.duration || 1;
  if (document.activeElement !== element('seek')) element('seek').value = track?.position ?? 0;
  if (document.activeElement !== element('volume')) element('volume').value = track?.volume ?? 0;
  updateCover();
  updatePlayerButtons();
}

function playerTimer() {
  clearTimeout(player.timer);
  if (player.connected && element('follow').checked && !document.hidden) {
    player.timer = setTimeout(refresh, 15000);
  }
}

async function playerJob(operation) {
  if (player.pending) return;
  player.pending = true;
  clearTimeout(player.timer);
  updatePlayerButtons();
  try { await operation(); }
  catch (error) {
    renderPlayback(null);
    element('follow').checked = false;
    show('player-status', error.message);
  } finally {
    player.pending = false;
    updatePlayerButtons();
    playerTimer();
  }
}

async function checkSpotify() {
  const config = await invoke('spotify.status');
  player.connected = config.connected;
  show('player-status', player.connected ? 'Spotify подключён' : 'Подключите Spotify в настройках ⚙');
}

async function refreshPlayback() {
  show('player-status', 'Обновляем Spotify…');
  const state = await invoke('spotify.state');
  renderPlayback(state);
  show('player-status', state?.restricted ? 'Устройство ограничено' :
    state ? (state.playing ? 'Воспроизводится' : 'Пауза') : 'Запустите воспроизведение в Spotify');
}

function refresh() {
  return playerJob(async () => {
    if (!player.connected) await checkSpotify();
    if (player.connected) await refreshPlayback();
  });
}

function sendCommand(name, value) {
  const deviceId = player.value?.id;
  if (!deviceId) return;
  return playerJob(async () => {
    await invoke('spotify.command', { name, value, deviceId });
    await refreshPlayback();
  });
}

function chatButtons() {
  const blocked = !chat.connected || chat.busy || chat.sending;
  element('send').disabled = blocked;
  element('clear').disabled = blocked;
}

function renderChat(state) {
  if (state.version < chat.version) return;
  chat.connected = state.connected;
  chat.busy = state.busy;
  chatButtons();
  if (state.version === chat.version) return;
  chat.version = state.version;
  show('chat-status', !state.connected ? 'Подключите ИИ в настройках ⚙' :
    state.busy ? 'ИИ выполняет запрос…' : state.model);

  const fragment = document.createDocumentFragment();
  for (const turn of state.history) {
    const entry = document.createElement('article');
    entry.className = 'message';
    const caption = document.createElement('strong');
    caption.textContent = turn.role === 'user' ? 'Вы' : 'Music Live';
    entry.append(caption, turn.content);
    fragment.append(entry);
  }
  const list = element('messages');
  list.replaceChildren(fragment);
  list.scrollTop = list.scrollHeight;
}

async function checkChat() {
  clearTimeout(chat.timer);
  try {
    renderChat(await invoke('hub.status'));
    if (chat.busy && visibleView === 'chat' && !document.hidden) {
      chat.timer = setTimeout(checkChat, 1500);
    }
  } catch (error) { show('chat-status', error.message); }
}

function switchView(view) {
  visibleView = view;
  for (const section of ['player', 'chat']) {
    element(section).hidden = section !== view;
    element(section + '-tab').setAttribute('aria-pressed', String(section === view));
  }
  if (view === 'chat') void checkChat();
  else clearTimeout(chat.timer);
}

async function chatJob(operation) {
  if (chat.sending || chat.busy || !chat.connected) return;
  chat.sending = true;
  chatButtons();
  try { await operation(); }
  catch (error) { show('chat-status', error.message); }
  finally { chat.sending = false; chatButtons(); }
}

element('settings').addEventListener('click', async () => {
  try { await browser.runtime.openOptionsPage(); }
  catch { show('global-status', 'Не удалось открыть настройки'); }
});
for (const view of ['player', 'chat']) element(view + '-tab').onclick = () => switchView(view);
for (const button of commandButtons) button.onclick = () => sendCommand(button.dataset.command);
for (const id of ['seek', 'volume']) element(id).onchange = event => sendCommand(id, Number(event.target.value));
element('refresh').onclick = refresh;
element('follow').onchange = () => element('follow').checked ? refresh() : playerTimer();
element('art').onclick = ({ currentTarget: button }) => {
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
  updateCover();
};
element('cover').onload = ({ currentTarget: image }) => {
  image.hidden = element('art').getAttribute('aria-pressed') !== 'true';
};
element('cover').onerror = ({ currentTarget: image }) => { image.hidden = true; };

element('clear').onclick = () => chatJob(async () => renderChat(await invoke('hub.clear')));
element('ask-form').onsubmit = event => {
  event.preventDefault();
  const input = element('question');
  const question = input.value.trim();
  if (!question) return;
  void chatJob(async () => {
    show('chat-status', 'Запрос через ИИ…');
    renderChat(await invoke('hub.ask', {
      question, angle: element('angle').value, depth: element('depth').value
    }));
    if (input.value.trim() === question) input.value = '';
  });
};
element('question').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    element('ask-form').requestSubmit();
  }
};

function stopTimers() {
  clearTimeout(player.timer);
  clearTimeout(chat.timer);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopTimers();
  else {
    playerTimer();
    if (visibleView === 'chat') void checkChat();
  }
});
window.addEventListener('pagehide', stopTimers);
void playerJob(checkSpotify);
