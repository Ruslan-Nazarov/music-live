export async function jsonRequest(url, options = {}, timeout = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      ...options, signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store'
    });
    const raw = await response.text();
    let body = null;
    if (raw) {
      try { body = JSON.parse(raw); }
      catch { if (response.ok) throw new Error('Сервис вернул неожиданный формат ответа'); }
    }
    return { status: response.status, ok: response.ok, body, headers: response.headers };
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Сервис не ответил вовремя');
    if (error instanceof TypeError) throw new Error('Не удалось связаться с сервисом');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
