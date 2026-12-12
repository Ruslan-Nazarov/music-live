import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const source = name => new URL('../Firefox/' + name, import.meta.url);
const read = name => fs.readFile(source(name), 'utf8');
const idle = () => new Promise(resolve => setImmediate(resolve));

function control() {
  const attributes = new Map();
  return {
    disabled: false, checked: false, children: [], dataset: {}, textContent: '',
    setAttribute(key, value) { attributes.set(key, value); },
    getAttribute: key => attributes.get(key),
    removeAttribute: key => attributes.delete(key),
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener() {}
  };
}

test('manifest points Firefox directly at a packaged static popup and loads all resources', async () => {
  const manifest = JSON.parse(await read('manifest.json'));
  const paths = [manifest.browser_action.default_popup, manifest.browser_action.default_icon, manifest.background.page, manifest.options_ui.page];
  assert.equal(paths[0], 'popup.html');
  for (const file of paths) {
    const bytes = await fs.readFile(source(file));
    if (file.endsWith('.png')) assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    else {
      for (const [, linked] of bytes.toString().matchAll(/(?:href|src)="([^":]+)"/g)) {
        await fs.access(source(linked));
      }
    }
  }
  const html = await read(paths[0]);
  assert.match(html, /Пульт Spotify/);
  assert.match(html, /id="settings"/);
});

test('popup stays usable while Spotify is unavailable and can recover from initial failure', async () => {
  const html = await read('popup.html');
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, control()]));
  const commands = [...html.matchAll(/data-command="([^"]+)"/g)].map(([, command]) => {
    const button = command === 'toggle' ? nodes.get('play') : control();
    button.dataset.command = command;
    return button;
  });
  let initial = true;
  let failSpotify;
  const pending = new Promise((_, reject) => { failSpotify = reject; });
  const calls = [];

  globalThis.document = {
    getElementById: id => nodes.get(id), querySelectorAll: () => commands,
    hidden: false, createElement: control, createDocumentFragment: control, addEventListener() {}
  };
  globalThis.window = { addEventListener() {} };
  globalThis.browser = { runtime: { async sendMessage(message) {
    calls.push(message);
    let data;
    switch (message.action) {
      case 'spotify.status':
        if (initial) { initial = false; return pending; }
        data = { connected: true };
        break;
      case 'spotify.state':
        data = { id: 'desktop', title: 'Track', playing: true, duration: 1000, position: 500, volume: 50, blocked: {} };
        break;
      case 'spotify.command': data = true; break;
      case 'hub.status':
        data = { connected: true, busy: false, version: 1, history: [], model: 'ai-fast' };
        break;
      default: throw new Error('Unexpected route: ' + message.action);
    }
    return { ok: true, data };
  } } };

  await import(source('popup.js'));
  assert.deepEqual(calls.map(call => call.action), ['spotify.status']);
  nodes.get('chat-tab').onclick();
  await idle();
  assert.equal(nodes.get('send').disabled, false);
  assert.equal(nodes.get('chat-status').textContent, 'ai-fast');

  failSpotify(new Error('offline'));
  await idle();
  assert.match(nodes.get('player-status').textContent, /Нет связи/);
  nodes.get('player-tab').onclick();
  await nodes.get('refresh').onclick();
  assert.equal(nodes.get('track-name').textContent, 'Track');
  await nodes.get('play').onclick();
  assert.equal(calls.at(-2).action, 'spotify.command');
  assert.equal(calls.at(-2).deviceId, 'desktop');
  assert.equal(calls.at(-1).action, 'spotify.state');
});
