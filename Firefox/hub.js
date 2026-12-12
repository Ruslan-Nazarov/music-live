import { jsonRequest } from './network.js';

const LOCAL_ENDPOINT = 'http://127.0.0.1:8765/v1';

function providerEndpoint(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Укажите корректный адрес провайдера'); }
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  const openai = url.origin === 'https://api.openai.com';
  if ((!local && !openai) || url.username || url.password || url.search || url.hash ||
      !['/v1', '/v1/'].includes(url.pathname)) {
    throw new Error('Используйте OpenAI HTTPS или локальный адрес 127.0.0.1 с путём /v1');
  }
  return url.origin + '/v1';
}
const DEPTH = { short: 320, normal: 650, detailed: 1200 };
const ANGLES = {
  general: 'Свободный музыкальный диалог.',
  history: 'История музыки и контекст.',
  aesthetics: 'Эстетика и художественный замысел.',
  form: 'Форма, ритм, гармония и фактура.',
  recording: 'Запись, аранжировка и продюсирование.'
};

export function createHub({ fetchJSON = jsonRequest }) {
  let settings = null;
  let history = [];
  let working = false;
  let version = 0;

  async function status() {
    return {
      connected: Boolean(settings?.key), model: settings?.model ?? '', models: settings?.models ?? [],
      endpoint: settings?.endpoint ?? '', busy: working, version, history: [...history]
    };
  }

  async function update(operation) {
    if (working) throw new Error('Дождитесь завершения текущего запроса ИИ-провайдер');
    working = true;
    version++;
    try { await operation(); }
    finally {
      working = false;
      version++;
    }
    return status();
  }

  async function send(endpoint, path, key, payload) {
    const headers = { Authorization: 'Bearer ' + key };
    const options = { headers };
    if (payload) {
      options.method = 'POST';
      options.body = JSON.stringify(payload);
      headers['Content-Type'] = 'application/json';
      headers['Idempotency-Key'] = crypto.randomUUID();
    }
    const result = await fetchJSON(endpoint + path, options, payload ? 120000 : 5000);
    if (!result.ok) throw new Error('ИИ-провайдер: HTTP ' + result.status);
    return result.body;
  }

  function connect(key, endpoint = LOCAL_ENDPOINT) {
    return update(async () => {
      const value = typeof key === 'string' ? key.trim() : '';
      if (!value || !/^[\x21-\x7e]{1,4096}$/.test(value)) throw new Error('Введите ключ приложения ИИ-провайдер');
      endpoint = providerEndpoint(endpoint);
      const reply = await send(endpoint, '/models', value);
      const list = Array.isArray(reply?.data) ? reply.data : [];
      const models = [...new Set(list.map(model => model?.id).filter(id => typeof id === 'string' && id && id.length <= 200))];
      if (!models.length) throw new Error('ИИ-провайдер не сообщил о доступных моделях');
      const model = models.includes(settings?.model) ? settings.model : models.includes('ai-fast') ? 'ai-fast' : models[0];
      const next = { key: value, endpoint, models, model };
      if (settings?.key !== value || settings.endpoint !== endpoint) history = [];
      settings = next;
    });
  }

  function select(model) {
    return update(async () => {
      if (!settings?.models.includes(model)) throw new Error('Модель недоступна');
      const next = { ...settings, model };
      settings = next;
    });
  }

  function disconnect() {
    return update(async () => {
      settings = null;
      history = [];
    });
  }

  function clear() {
    return update(() => { history = []; });
  }

  function ask({ question, depth, angle }) {
    return update(async () => {
      if (!settings?.key || !settings.model) throw new Error('Подключите ИИ-провайдер в настройках');
      const text = typeof question === 'string' ? question.trim() : '';
      if (!text || text.length > 4000) throw new Error('Введите вопрос до 4000 символов');
      const turn = { role: 'user', content: text };
      const result = await send(settings.endpoint, '/responses', settings.key, {
        model: settings.model,
        instructions: 'Вы музыкальный собеседник. Отвечайте по-русски. Отмечайте неопределённость и не утверждайте, что слышите запись. ' +
          (Object.hasOwn(ANGLES, angle) ? ANGLES[angle] : ANGLES.general),
        input: [...history.slice(-8), turn],
        max_output_tokens: Object.hasOwn(DEPTH, depth) ? DEPTH[depth] : DEPTH.short,
        store: false
      });
      const output = Array.isArray(result?.output) ? result.output : [];
      const answer = output.filter(item => item?.type === 'message')
        .flatMap(item => Array.isArray(item.content) ? item.content : [])
        .filter(item => item?.type === 'output_text' && typeof item.text === 'string')
        .map(item => item.text).join('\n').trim();
      if (!answer) throw new Error('ИИ-провайдер не вернул текст ответа');
      history = [...history, turn, { role: 'assistant', content: answer.slice(0, 8000) }].slice(-24);
    });
  }

  return { status, connect, select, disconnect, clear, ask };
}
