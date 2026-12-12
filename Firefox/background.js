import { createSpotify } from './spotify.js';
import { createHub } from './hub.js';

// OAuth access and refresh tokens are bound to the current browser session.
const session = new Map();
const storage = {
  async get(key) { return { [key]: session.get(key) }; },
  async set(values) { for (const [key, value] of Object.entries(values)) session.set(key, value); },
  async remove(key) { session.delete(key); }
};
const spotify = createSpotify({ storage, identity: browser.identity });
const hub = createHub({});
const routes = new Map([
  ['spotify.status', spotify.config],
  ['spotify.connect', ({ clientId }) => spotify.connect(clientId)],
  ['spotify.disconnect', spotify.disconnect],
  ['spotify.state', spotify.state],
  ['spotify.command', spotify.command],
  ['hub.status', hub.status],
  ['hub.connect', ({ key, endpoint }) => hub.connect(key, endpoint)],
  ['hub.model', ({ model }) => hub.select(model)],
  ['hub.disconnect', hub.disconnect],
  ['hub.clear', hub.clear],
  ['hub.ask', hub.ask]
]);

browser.runtime.onMessage.addListener(async (message, sender) => {
  if (sender.id !== browser.runtime.id || !routes.has(message?.action)) {
    return { ok: false, error: 'Неизвестная команда расширения' };
  }
  try {
    return { ok: true, data: await routes.get(message.action)(message) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.slice(0, 250) : 'Ошибка расширения' };
  }
});
