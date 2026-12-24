'use strict';
const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'RUB', maximumFractionDigits: 0});
const dateTime = new Intl.DateTimeFormat('ru-RU', {dateStyle: 'short', timeStyle: 'short'});
let dirty = false;
let busy = false;
let sequence = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function message(id, text, error = false) {
  const node = byId(id);
  node.classList.toggle('error', error);
  node.textContent = text;
}

async function request(path, method = 'GET', body) {
  let response;
  try {
    response = await fetch('/api/admin/' + path, {
      method, cache: 'no-store', credentials: 'same-origin',
      headers: body === undefined ? {} : {'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    throw new Error('Сервер недоступен. Проверьте соединение и повторите действие.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== 'login') showLogin();
    throw new Error(data.message || data.error || 'Не удалось выполнить запрос.');
  }
  return data;
}

function showLogin() {
  byId('loading').hidden = true;
  byId('login').hidden = false;
  byId('panel').hidden = true;
  byId('logout').hidden = true;
  byId('password').focus();
}

function modified(value) {
  dirty = value;
  byId('editState').textContent = value ? 'Есть несохранённые изменения' : '';
  byId('save').disabled = !value || busy;
  if (value) message('notice', '');
}

function makeField(parent, caption, type, key, value, maxLength) {
  const box = element('div');
  const label = element('label', caption);
  const input = element(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') input.type = type;
  input.id = 'edit-' + (++sequence);
  input.dataset.field = key;
  label.htmlFor = input.id;
  input.required = true;
  input.value = value ?? '';
  if (maxLength) input.maxLength = maxLength;
  if (type === 'date') box.className = 'dateField';
  box.append(label, input);
  parent.append(box);
  return input;
}

function appendNews(item, expanded = false) {
  const details = element('details', undefined, 'newsItem');
  details.dataset.id = item.id;
  details.open = expanded;
  const summary = element('summary', item.title || 'Новая новость');
  const fields = element('div', undefined, 'newsFields');
  const title = makeField(fields, 'Заголовок новости', 'text', 'title', item.title, 180);
  title.addEventListener('input', () => { summary.textContent = title.value.trim() || 'Новая новость'; });
  makeField(fields, 'Дата', 'date', 'date', item.date);
  makeField(fields, 'Текст новости', 'textarea', 'body', item.body, 3000);
  const source = makeField(fields, 'Ссылка на источник', 'url', 'url', item.url, 1500);
  source.placeholder = 'https://';
  source.pattern = 'https://.+';
  source.title = 'Укажите полный адрес источника с https://';
  const remove = element('button', 'Убрать новость', 'remove');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (confirm('Убрать эту новость с витрины после сохранения?')) {
      details.remove();
      modified(true);
    }
  });
  fields.append(remove);
  details.append(summary, fields);
  byId('news').append(details);
  if (expanded) title.focus();
}

function showOrders(orders) {
  const tbody = byId('orders');
  tbody.replaceChildren();
  byId('empty').hidden = orders.length > 0;
  const labels = {pending: 'Ожидает оплаты', succeeded: 'Оплачен', canceled: 'Отменён', waiting_for_capture: 'Ожидает списания'};
  for (const order of orders) {
    const row = element('tr');
    const time = new Date(order.createdAt);
    const service = element('td', order.serviceName);
    service.append(element('small', '№ ' + order.id, 'metadata'));
    const result = element('td');
    const status = element('span', labels[order.status] || order.status, 'status');
    if (Object.hasOwn(labels, order.status)) status.classList.add(order.status);
    const method = order.method === 'sbp' ? 'СБП' : 'Карта';
    const mode = order.mode === 'demo' ? 'Демо' : 'ЮKassa';
    result.append(status, element('small', method + ' · ' + mode, 'metadata'));
    row.append(element('td', Number.isNaN(time.getTime()) ? '—' : dateTime.format(time)),
      service, element('td', order.email), element('td', money.format(order.amount)), result);
    tbody.append(row);
  }
}

function render(state) {
  byId('brand').textContent = state.title;
  document.title = 'Управление сайтом · ' + state.title;
  byId('siteTitle').value = state.title;
  byId('prices').replaceChildren();
  for (const service of state.services) {
    const row = element('div', undefined, 'price');
    const label = element('label', service.name);
    const price = element('input');
    price.id = 'price-' + service.id;
    price.dataset.id = service.id;
    Object.assign(price, {type: 'number', min: '1', step: '1', required: true, value: service.price});
    label.htmlFor = price.id;
    row.append(label, price);
    byId('prices').append(row);
  }
  byId('news').replaceChildren();
  state.news.forEach(item => appendNews(item));
  showOrders(state.orders);
  byId('loading').hidden = true;
  byId('login').hidden = true;
  byId('panel').hidden = false;
  byId('logout').hidden = false;
  modified(false);
}

function tab(showHistory) {
  byId('catalog').hidden = showHistory;
  byId('history').hidden = !showHistory;
  byId(showHistory ? 'ordersTab' : 'catalogTab').setAttribute('aria-current', 'page');
  byId(showHistory ? 'catalogTab' : 'ordersTab').removeAttribute('aria-current');
  message('notice', '');
}

async function refreshOrders() {
  byId('refresh').disabled = true;
  try {
    const state = await request('state');
    showOrders(state.orders);
  } catch (error) {
    message(byId('login').hidden ? 'notice' : 'loginNote', error.message, true);
  } finally {
    byId('refresh').disabled = false;
  }
}

byId('catalogTab').onclick = () => tab(false);
byId('ordersTab').onclick = () => { tab(true); refreshOrders(); };
byId('refresh').onclick = refreshOrders;
byId('catalog').addEventListener('input', () => modified(true));
byId('add').onclick = () => {
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  appendNews({id: crypto.randomUUID(), date: today}, true);
  modified(true);
};

byId('loginForm').onsubmit = async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  message('loginNote', '');
  try {
    await request('login', 'POST', {password: byId('password').value});
    render(await request('state'));
    byId('password').value = '';
    tab(false);
  } catch (error) {
    message('loginNote', error.message, true);
  } finally {
    submit.disabled = false;
  }
};

byId('logout').onclick = async () => {
  if (dirty && !confirm('Выйти и потерять несохранённые изменения?')) return;
  try {
    await request('logout', 'POST', {});
    modified(false);
    byId('orders').replaceChildren();
    showLogin();
    message('loginNote', '');
  } catch (error) { message('notice', error.message, true); }
};

byId('catalog').onsubmit = async event => {
  event.preventDefault();
  if (busy || !dirty) return;
  const form = event.target;
  const invalid = form.querySelector(':invalid');
  if (invalid) {
    const details = invalid.closest('details');
    if (details) details.open = true;
    invalid.reportValidity();
    return;
  }
  const payload = {
    title: byId('siteTitle').value.trim(),
    services: Array.from(byId('prices').querySelectorAll('input'), input => ({id: input.dataset.id, price: Number(input.value)})),
    news: Array.from(byId('news').children, item => {
      const article = {id: item.dataset.id};
      item.querySelectorAll('[data-field]').forEach(field => { article[field.dataset.field] = field.value.trim(); });
      return article;
    })
  };
  busy = true;
  form.inert = true;
  byId('save').textContent = 'Сохранение…';
  try {
    await request('catalog', 'PUT', payload);
    byId('brand').textContent = payload.title;
    document.title = 'Управление сайтом · ' + payload.title;
    modified(false);
    byId('editState').textContent = 'Изменения сохранены';
  } catch (error) {
    const target = byId('login').hidden ? 'notice' : 'loginNote';
    message(target, error.message, true);
    byId(target).scrollIntoView({block: 'center'});
  } finally {
    busy = false;
    form.inert = false;
    byId('save').disabled = !dirty;
    byId('save').textContent = 'Сохранить изменения';
  }
};

window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = ''; }
});
request('state').then(render).catch(error => {
  if (byId('login').hidden) { showLogin(); message('loginNote', error.message, true); }
});
