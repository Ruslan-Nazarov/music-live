import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const location = process.argv[2];
if (!location) throw new Error('Pass the Firefox executable path');
const profile = await mkdtemp(path.join(process.cwd(), '.firefox-smoke-'));
const port = 39000 + Math.floor(Math.random() * 15000);
await writeFile(path.join(profile, 'user.js'), [
  'user_pref("marionette.port", ' + port + ');',
  'user_pref("browser.startup.homepage_override.mstone", "ignore");',
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  'user_pref("browser.startup.page", 0);'
].join('\n'));
const firefox = spawn(location, ['-headless', '-no-remote', '-profile', profile,
  '--marionette', '--remote-allow-system-access', 'about:blank'],
{ windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
let startupError;
firefox.on('error', error => { startupError = error; });
firefox.stderr.on('data', chunk => process.stderr.write(chunk));

async function connect() {
  for (let i = 0; i < 35; i++) {
    if (startupError) throw startupError;
    try {
      return await new Promise((resolve, reject) => {
        const connection = net.createConnection({ host: '127.0.0.1', port });
        connection.once('connect', () => resolve(connection));
        connection.once('error', reject);
      });
    } catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error;
      await pause(500);
    }
  }
  throw new Error('Isolated Firefox did not start Marionette');
}

let socket;
try {
  socket = await connect();
  const pending = new Map();
  let buffer = Buffer.alloc(0);
  let index = 0;
  let hello;
  const greeting = new Promise(resolve => { hello = resolve; });
  socket.on('data', bytes => {
    buffer = Buffer.concat([buffer, bytes]);
    while (buffer.length) {
      const colon = buffer.indexOf(58);
      if (colon < 0) break;
      const length = Number(buffer.subarray(0, colon));
      if (buffer.length < colon + 1 + length) break;
      const message = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length));
      buffer = buffer.subarray(colon + 1 + length);
      if (!Array.isArray(message)) hello(message);
      else {
        const [, id, error, result] = message;
        const reply = pending.get(id);
        if (reply) {
          pending.delete(id);
          if (error) reply.reject(new Error(JSON.stringify(error)));
          else reply.resolve(result);
        }
      }
    }
  });
  function send(command, params = {}) {
    const id = ++index;
    return new Promise((resolve, reject) => {
      const limit = setTimeout(() => reject(new Error('Timeout: ' + command)), 10000);
      pending.set(id, {
        resolve: result => { clearTimeout(limit); resolve(result); },
        reject: error => { clearTimeout(limit); reject(error); }
      });
      const serialized = JSON.stringify([0, id, command, params]);
      socket.write(Buffer.byteLength(serialized) + ':' + serialized);
    });
  }
  await Promise.race([greeting, pause(3000, null, { ref: false }).then(() => { throw new Error('No Firefox greeting'); })]);
  const session = await send('WebDriver:NewSession', { capabilities: { alwaysMatch: {}, firstMatch: [{}] } });
  console.log('Firefox session:', session.capabilities?.browserVersion);
  await send('Addon:Install', { path: path.resolve('Firefox'), temporary: true });
  await send('Marionette:SetContext', { value: 'chrome' });
  const execute = async script => (await send('WebDriver:ExecuteScript', { script, args: [], newSandbox: true })).value;
  const selector = '[data-extensionid="music-live-public@example.invalid"].unified-extensions-item-action-button';
  const button = await execute('return window.document.querySelector(' + JSON.stringify(selector) + ')?.id || null;');
  assert.ok(button, 'The toolbar button must exist');
  console.log('Toolbar button:', button);
  const ref = await send('WebDriver:FindElement', { using: 'css selector', value: selector });
  const elementRef = ref.value ?? ref;
  const click = () => send('WebDriver:ElementClick', { id: Object.values(elementRef)[0] });
  const findPanel = '[...window.document.querySelectorAll("panel")].find(p => p.state === "open" && ' +
    '[...p.querySelectorAll("browser")].some(b => b.currentURI?.spec.endsWith("/popup.html")))';
  async function until(check) {
    for (let i = 0; i < 25; i++) {
      if (await check()) return true;
      await pause(100);
    }
    return false;
  }
  for (let cycle = 1; cycle <= 5; cycle++) {
    await click();
    assert.equal(await until(() => execute('return !!(' + findPanel + ');')), true, 'One click must open the panel on cycle ' + cycle);
    await execute('(' + findPanel + ').hidePopup();');
    assert.equal(await until(async () => !await execute('return !!(' + findPanel + ');')), true);
  }
  console.log('PASS: five single clicks opened the native popup in Firefox');
  await send('Marionette:Quit', { flags: ['eAttemptQuit'] }).catch(() => {});
} finally {
  socket?.destroy();
  if (firefox.exitCode === null) firefox.kill();
}

