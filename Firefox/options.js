import { element, invoke, show } from './client.js';

function showSpotify(state) {
  show('redirect', state.redirect);
  element('copy').disabled = false;
  if (state.clientId) element('client-id').value = state.clientId;
  show('spotify-status', state.connected ? 'Spotify подключён' : 'Spotify не подключён');
  element('spotify-disconnect').disabled = !state.connected;
}

function showHub(state) {
  const select = element('model');
  if (state.endpoint) element('hub-endpoint').value = state.endpoint;
  select.replaceChildren(...state.models.map(model => new Option(model, model)));
  select.value = state.model;
  select.disabled = !state.connected || state.busy;
  element('hub-disconnect').disabled = !state.connected || state.busy;
  show('hub-status', state.connected ? 'ИИ подключён' : 'ИИ не подключён');
}

async function job(service, operation) {
  const ids = [service + '-connect', service + '-disconnect'];
  if (service === 'hub') ids.push('model');
  const before = ids.map(id => element(id).disabled);
  for (const id of ids) element(id).disabled = true;
  show(service + '-status', 'Выполняется…');
  try {
    const state = await operation();
    if (service === 'spotify') showSpotify(state);
    else showHub(state);
  } catch (error) {
    ids.forEach((id, index) => { element(id).disabled = before[index]; });
    show(service + '-status', error.message);
  } finally {
    element(ids[0]).disabled = false;
  }
}

element('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(element('redirect').textContent);
    show('spotify-status', 'Redirect URI скопирован');
  } catch { show('spotify-status', 'Выделите и скопируйте Redirect URI вручную'); }
};
element('spotify-form').onsubmit = event => {
  event.preventDefault();
  void job('spotify', () => invoke('spotify.connect', { clientId: element('client-id').value }));
};
element('spotify-disconnect').onclick = () => job('spotify', () => invoke('spotify.disconnect'));
element('hub-form').onsubmit = event => {
  event.preventDefault();
  const input = element('hub-key');
  const key = input.value;
  input.value = '';
  void job('hub', () => invoke('hub.connect', { key, endpoint: element('hub-endpoint').value }));
};
element('hub-disconnect').onclick = () => job('hub', () => invoke('hub.disconnect'));
element('model').onchange = ({ target }) => job('hub', () => invoke('hub.model', { model: target.value }));
void job('spotify', () => invoke('spotify.status'));
void job('hub', () => invoke('hub.status'));
