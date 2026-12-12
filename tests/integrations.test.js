import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpotify } from '../Firefox/spotify.js';
import { createHub } from '../Firefox/hub.js';

function storage() {
  const data = {};
  return {
    get: async key => ({ [key]: data[key] }),
    set: async fields => Object.assign(data, fields),
    remove: async key => { delete data[key]; }
  };
}
const response = (status, body, headers = {}) => ({ status, body, ok: status < 300, headers: new Headers(headers) });
const CLIENT_ID = 'a'.repeat(32);
const baseState = {
  device: { id: 'desktop', name: 'Spotify Desktop', volume_percent: 55 },
  item: { name: 'Track', artists: [null, { name: 'Artist' }], duration_ms: 200000 },
  is_playing: true, progress_ms: 42000
};

test('Spotify clean startup, PKCE, refresh, active-device targeting and logout', async () => {
  const calls = [];
  const redirect = 'https://music-live.extensions.allizom.org/';
  let mismatch = false;
  const spotify = createSpotify({
    storage: storage(),
    identity: {
      getRedirectURL: () => redirect,
      async launchWebAuthFlow({ url }) {
        const { searchParams } = new URL(url);
        assert.equal(searchParams.get('redirect_uri'), redirect);
        assert.match(searchParams.get('code_challenge'), /^[a-zA-Z0-9_-]{43}$/);
        assert.equal(searchParams.get('code_challenge_method'), 'S256');
        return redirect + '?code=test&state=' + searchParams.get('state');
      }
    },
    async fetchJSON(url, options) {
      calls.push({ url, options });
      if (url.endsWith('/api/token')) {
        if (options.body.get('grant_type') === 'authorization_code') {
          assert.match(options.body.get('code_verifier'), /^[a-zA-Z0-9_-]{43}$/);
          return response(200, { access_token: 'first', refresh_token: 'keep', expires_in: 1 });
        }
        assert.equal(options.body.get('refresh_token'), 'keep');
        return response(200, { access_token: 'renewed', expires_in: 3600 });
      }
      assert.equal(options.headers.Authorization, 'Bearer renewed');
      if (options.method === 'GET') return response(200, mismatch ? { ...baseState, device: { id: 'speaker' } } : baseState);
      assert.equal(new URL(url).pathname, '/v1/me/player/pause');
      assert.equal(new URL(url).searchParams.get('device_id'), 'desktop');
      return response(204, null);
    }
  });

  assert.deepEqual(await spotify.config(), { connected: false, clientId: '', redirect });
  assert.equal(calls.length, 0);
  assert.equal((await spotify.connect(CLIENT_ID)).connected, true);
  const [track, repeated] = await Promise.all([spotify.state(), spotify.state()]);
  assert.deepEqual(track, repeated);
  assert.equal(track.artist, 'Artist');
  assert.equal(calls.filter(call => call.options.method === 'GET').length, 1);
  await spotify.command({ name: 'toggle', deviceId: track.id });
  mismatch = true;
  await assert.rejects(spotify.command({ name: 'toggle', deviceId: track.id }), /устройство изменилось/);
  assert.equal(calls.filter(call => call.options.method === 'PUT').length, 1);
  assert.equal((await spotify.disconnect()).connected, false);
});

test('Spotify rejects invalid OAuth callbacks and observes rate limiting', async () => {
  const local = storage();
  const redirect = 'https://test.example/';
  let calls = 0;
  const service = createSpotify({
    storage: local,
    identity: {
      getRedirectURL: () => redirect,
      launchWebAuthFlow: async () => redirect + '?code=test&state=incorrect'
    },
    async fetchJSON() { calls++; return response(429, null, { 'Retry-After': '60' }); }
  });
  await assert.rejects(service.connect(CLIENT_ID), /не подтвердил/);
  assert.equal(calls, 0);

  await local.set({ 'musicLive.v1.spotify': { clientId: CLIENT_ID, access: 'test', expires: Date.now() + 90000, refresh: 'test' } });
  const limited = createSpotify({
    storage: local, identity: { getRedirectURL: () => redirect },
    async fetchJSON() { calls++; return response(429, null, { 'Retry-After': '60' }); }
  });
  await assert.rejects(limited.state(), /частоту/);
  await assert.rejects(limited.state(), /Лимит/);
  assert.equal(calls, 1);
});

test('AI Hub connects, prevents duplicate requests, and sends only dialogue', async () => {
  let answer;
  let requestStarted;
  const ready = new Promise(resolve => { requestStarted = resolve; });
  const calls = [];
  const hub = createHub({
    storage: storage(),
    async fetchJSON(url, options) {
      calls.push(url);
      assert.equal(options.headers.Authorization, 'Bearer TEST-KEY');
      if (url.endsWith('/models')) return response(200, { data: [{ id: 'ai-fast' }] });
      const body = JSON.parse(options.body);
      assert.deepEqual(body.input, [{ role: 'user', content: 'Вопрос о музыке' }]);
      assert.equal(body.store, false);
      assert.equal(body.max_output_tokens, 320);
      assert.ok(options.headers['Idempotency-Key']);
      requestStarted();
      return new Promise(resolve => { answer = resolve; });
    }
  });

  assert.equal((await hub.status()).connected, false);
  assert.deepEqual(calls, []);
  const config = await hub.connect('TEST-KEY');
  assert.equal(config.model, 'ai-fast');
  assert.equal(JSON.stringify(config).includes('TEST-KEY'), false);
  const pending = hub.ask({ question: 'Вопрос о музыке', depth: 'short', angle: 'history' });
  await ready;
  await assert.rejects(hub.ask({ question: 'Дубль' }), /текущего запроса/);
  answer(response(200, { output: [{ type: 'message', content: [{ type: 'output_text', text: '<b>Ответ</b>' }] }] }));
  assert.equal((await pending).history.at(-1).content, '<b>Ответ</b>');
  assert.deepEqual((await hub.clear()).history, []);
  assert.equal((await hub.disconnect()).connected, false);
  assert.equal(calls.length, 2);
});

test('AI endpoint restricts key destinations and forgets credentials between sessions', async () => {
  const requests = [];
  const fetchJSON = async (url) => {
    requests.push(url);
    return response(200, { data: [{ id: 'model-demo' }] });
  };
  const hub = createHub({ fetchJSON });
  await assert.rejects(hub.connect('fictional-key', 'https://api.openai.com.attacker.example/v1'));
  await assert.rejects(hub.connect('fictional-key', 'http://127.0.0.1:9999/wrong'));
  assert.deepEqual(requests, []);
  assert.equal((await hub.connect('fictional-key', 'https://api.openai.com/v1')).model, 'model-demo');
  assert.deepEqual(requests, ['https://api.openai.com/v1/models']);
  assert.equal((await createHub({ fetchJSON }).status()).connected, false);
});
