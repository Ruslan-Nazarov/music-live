export const element = id => document.getElementById(id);

export async function invoke(action, parameters = {}) {
  let reply;
  try { reply = await browser.runtime.sendMessage({ ...parameters, action }); }
  catch { throw new Error('Нет связи с расширением. Закройте и снова откройте панель.'); }
  if (!reply?.ok) throw new Error(reply?.error || 'Расширение не ответило');
  return reply.data;
}

export function show(id, value) {
  element(id).textContent = value ?? '';
}
