import { jsonRequest } from './network.js';

const KEY = 'musicLive.v1.spotify';
const ACCOUNTS = 'https://accounts.spotify.com';
const PLAYER = 'https://api.spotify.com/v1/me/player';
const clip = (value, length = 180) => typeof value === 'string' ? value.slice(0, length) : '';
const integer = (value, min, max) =>
  Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value))) : min;
const encoded = bytes =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const nonce = () => encoded(crypto.getRandomValues(new Uint8Array(32)));

function normalize(body) {
  const device = body?.device;
  if (!device) return null;
  const item = body.item;
  const artists = Array.isArray(item?.artists) ? item.artists.slice(0, 8) : [];
  const cover = item?.album?.images?.[0]?.url ?? item?.images?.[0]?.url;
  const link = item?.external_urls?.spotify;
  const disallows = body.actions?.disallows ?? {};
  return {
    id: clip(device.id, 256), device: clip(device.name), restricted: device.is_restricted === true,
    title: clip(item?.name) || 'Spotify', artist: clip(artists.map(a => clip(a?.name)).filter(Boolean).join(', ') || item?.show?.name),
    album: clip(item?.album?.name), playing: body.is_playing === true,
    cover: typeof cover === 'string' && /^https:\/\/(i|mosaic)\.scdn\.co\/[\w/-]+$/.test(cover) ? cover : '',
    link: typeof link === 'string' && /^https:\/\/open\.spotify\.com\/(track|episode)\/[a-z0-9]{22}$/i.test(link) ? link : '',
    duration: integer(item?.duration_ms, 0, 86400000), position: integer(body.progress_ms, 0, 86400000),
    volume: device.supports_volume !== false && Number.isFinite(device.volume_percent) ? integer(device.volume_percent, 0, 100) : null,
    shuffle: body.shuffle_state === true, repeat: ['context', 'track'].includes(body.repeat_state) ? body.repeat_state : 'off',
    blocked: {
      toggle: body.is_playing ? disallows.pausing === true : disallows.resuming === true,
      next: disallows.skipping_next === true, previous: disallows.skipping_prev === true,
      seek: disallows.seeking === true, shuffle: disallows.toggling_shuffle === true,
      repeat: disallows.toggling_repeat_context === true || disallows.toggling_repeat_track === true
    }
  };
}

export function createSpotify({ storage, identity, fetchJSON = jsonRequest }) {
  let current = null;
  let requestInProgress = null;
  let changeInProgress = false;
  let retryAt = 0;
  const loaded = storage.get(KEY).then(result => {
    const saved = result[KEY];
    if (saved?.refresh && saved?.clientId) current = saved;
  });

  async function config() {
    await loaded;
    return { connected: Boolean(current), clientId: current?.clientId ?? '', redirect: identity.getRedirectURL() };
  }

  async function save(session) {
    if (session) await storage.set({ [KEY]: session });
    else await storage.remove(KEY);
    current = session;
  }

  async function token(parameters) {
    return fetchJSON(ACCOUNTS + '/api/token', { method: 'POST', body: new URLSearchParams(parameters) });
  }

  function tokenSession(result, clientId, previousRefresh) {
    const data = result.body;
    const refresh = data?.refresh_token || previousRefresh;
    if (!result.ok || !data?.access_token || !refresh || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
      if (!result.ok) throw new Error('Авторизация Spotify: HTTP ' + result.status);
      throw new Error('Spotify не вернул пригодную сессию');
    }
    return { clientId, access: data.access_token, refresh, expires: Date.now() + data.expires_in * 1000 };
  }

  async function exclusive(action) {
    await loaded;
    if (changeInProgress || requestInProgress) throw new Error('Дождитесь текущей операции Spotify');
    changeInProgress = true;
    try { return await action(); }
    finally { changeInProgress = false; }
  }

  function connect(clientId) {
    return exclusive(async () => {
      const id = typeof clientId === 'string' ? clientId.trim() : '';
      if (!/^[a-z0-9]{32}$/i.test(id)) throw new Error('Введите Client ID из Spotify Developer Dashboard');
      const redirect = identity.getRedirectURL();
      const verifier = nonce();
      const state = nonce();
      const challenge = encoded(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      const query = new URLSearchParams({
        client_id: id, response_type: 'code', redirect_uri: redirect, state,
        code_challenge_method: 'S256', code_challenge: challenge,
        scope: 'user-read-playback-state user-modify-playback-state'
      });

      let callback;
      try {
        callback = new URL(await identity.launchWebAuthFlow({ url: ACCOUNTS + '/authorize?' + query, interactive: true }));
      } catch {
        throw new Error('Вход Spotify не завершён. Проверьте Client ID и Redirect URI.');
      }
      const expected = new URL(redirect);
      const code = callback.searchParams.get('code');
      if (callback.origin !== expected.origin || callback.pathname !== expected.pathname ||
          callback.searchParams.get('state') !== state || !code) {
        throw new Error('Spotify не подтвердил вход');
      }
      const result = await token({
        grant_type: 'authorization_code', client_id: id, redirect_uri: redirect, code, code_verifier: verifier
      });
      await save(tokenSession(result, id));
      retryAt = 0;
      return config();
    });
  }

  function disconnect() {
    return exclusive(async () => {
      await save(null);
      retryAt = 0;
      return config();
    });
  }

  async function access(force = false) {
    if (!current) throw new Error('Подключите Spotify в настройках');
    if (!force && current.expires > Date.now() + 30000) return current.access;

    const { clientId, refresh } = current;
    const result = await token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh });
    if (!result.ok && result.body?.error === 'invalid_grant') {
      await save(null);
      throw new Error('Сессия Spotify истекла. Подключите аккаунт снова.');
    }
    await save(tokenSession(result, clientId, refresh));
    return current.access;
  }

  async function api(path = '', method = 'GET') {
    if (retryAt > Date.now()) {
      throw new Error('Лимит Spotify. Повторите через ' + Math.ceil((retryAt - Date.now()) / 1000) + ' с.');
    }
    const attempt = async force => fetchJSON(PLAYER + path, {
      method, headers: { Authorization: 'Bearer ' + await access(force) }
    });
    let result = await attempt(false);
    if (result.status === 401 && method === 'GET') result = await attempt(true);
    if (result.status === 429) {
      const delay = Number(result.headers.get('Retry-After'));
      retryAt = Date.now() + (delay > 0 ? delay : 60) * 1000;
      throw new Error('Spotify ограничил частоту запросов');
    }
    if (result.status === 401) {
      if (current) current.expires = 0;
      throw new Error('Обновите состояние Spotify и попробуйте снова');
    }
    if (result.status === 403) throw new Error('Spotify отказал в доступе. Проверьте Premium, разрешения и устройство.');
    if (result.status === 404) throw new Error('В Spotify нет активного устройства');
    if (!result.ok) throw new Error('Сбой Spotify: HTTP ' + result.status);
    return result.body;
  }

  async function state() {
    await loaded;
    if (changeInProgress) throw new Error('Дождитесь текущей операции Spotify');
    if (!requestInProgress) {
      requestInProgress = api().then(normalize).finally(() => { requestInProgress = null; });
    }
    return requestInProgress;
  }

  function command({ name, deviceId, value }) {
    return exclusive(async () => {
      const player = normalize(await api());
      if (!player?.id || player.id !== deviceId || player.restricted) {
        throw new Error('Активное устройство изменилось или недоступно. Обновите пульт.');
      }
      if (player.blocked[name] === true) throw new Error('Команда недоступна для текущей записи');
      const query = new URLSearchParams({ device_id: player.id });
      let endpoint = name;
      let method = 'PUT';
      switch (name) {
        case 'toggle': endpoint = player.playing ? 'pause' : 'play'; break;
        case 'next':
        case 'previous': method = 'POST'; break;
        case 'seek':
          if (!player.duration || !Number.isFinite(value)) throw new Error('Позиция недоступна');
          query.set('position_ms', integer(value, 0, player.duration));
          break;
        case 'volume':
          if (player.volume === null || !Number.isFinite(value)) throw new Error('Громкость недоступна');
          query.set('volume_percent', integer(value, 0, 100));
          break;
        case 'shuffle': query.set('state', String(!player.shuffle)); break;
        case 'repeat': query.set('state', { off: 'context', context: 'track', track: 'off' }[player.repeat]); break;
        default: throw new Error('Неизвестная команда');
      }
      await api('/' + endpoint + '?' + query, method);
      return true;
    });
  }

  return { config, connect, disconnect, state, command };
}
