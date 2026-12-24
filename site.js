"use strict";

const $ = (s) => document.querySelector(s);
const money = (v) => new Intl.NumberFormat("ru-RU").format(v) + " ₽";
const when = (value) => new Intl.DateTimeFormat("ru-RU", {day:"numeric", month:"long", year:"numeric"}).format(new Date(value + "T12:00:00"));
const dialog = $("#checkout");
const body = $("#dialog-body");
let catalog;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
async function api(path, payload) {
  const options = payload ? {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)} : {};
  let response;
  try { response = await fetch(path, options); }
  catch { throw new Error("Сервер недоступен. Проверьте соединение и повторите попытку."); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос. Попробуйте ещё раз.");
  return data;
}

const drawings = [
  '<path d="M3 4h18v13H10l-5 4v-4H3zM7 8h10M7 12h7"/>',
  '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h6"/>',
  '<path d="m2 10 5-5 4 1 3-1 8 5-5 7-3 2-5-2-5-5m10-7-5 5 2 2 3-2 5 5M7 15l3-3m0 5 3-3"/>',
  '<path d="m2 11 10-8 10 8M5 10v11h14V10m-9 11v-7h4v7"/>',
  '<path d="M12 2c2 2 5 3 9 4v6c0 5-5 9-9 11-4-2-9-6-9-11V6c4-1 7-2 9-4zM8 12l3 3 5-6"/>',
  '<path d="m2 8 10-5 10 5H2zm2 12h16M6 10v7m4-7v7m4-7v7m4-7v7M3 22h18"/>'
];
function serviceCard(service, i) {
  const card = element("article", undefined, "service");
  const head = element("div", undefined, "service-head");
  const icon = element("span", undefined, "service-icon");
  icon.setAttribute("aria-hidden","true");
  icon.innerHTML = '<svg viewBox="0 0 24 24">' + drawings[i % drawings.length] + '</svg>';
  const price = element("span", undefined, "price");
  price.append(element("small","от "), money(service.price));
  head.append(icon,price);
  const buy = element("button","Оформить услугу");
  buy.setAttribute("aria-label","Оформить услугу «" + service.name + "»");
  buy.onclick = () => startCheckout(service);
  card.append(head,element("h3",service.name),element("p",service.description),buy);
  return card;
}
function newsItem(item) {
  const article = element("article", undefined, "article");
  const date = element("time",when(item.date));
  date.dateTime = item.date;
  const content = element("div");
  content.append(element("h3",item.title), element("p",item.body));
  article.append(date,content);
  if (/^https?:\/\//i.test(item.url)) {
    const source = element("a","Первоисточник");
    source.href = item.url; source.target="_blank"; source.rel="noopener noreferrer";
    article.append(source);
  }
  return article;
}
async function loadCatalog() {
  const status = $("#catalog-status");
  status.textContent = "Загружаем услуги…";
  try {
    catalog = await api("/api/catalog");
    document.querySelectorAll("[data-brand]").forEach(n => n.textContent=catalog.title);
    document.title = catalog.title + " — юридические услуги";
    $("#cards").replaceChildren(...catalog.services.map(serviceCard));
    $("#articles").replaceChildren(...catalog.news.map(newsItem));
    if (!catalog.news.length) $("#articles").textContent="Публикации скоро появятся.";
    status.textContent="";
  } catch (e) {
    const retry=element("button","Повторить");
    retry.onclick=loadCatalog;
    status.replaceChildren(e.message+" ",retry);
  }
}
function page(label, title) {
  const heading = element("h2", title);
  heading.id="dialog-title";
  body.replaceChildren(element("p",label,"eyebrow"),heading);
  if (!dialog.open) dialog.showModal();
}
function showError(parent,error) {
  parent.querySelector(".error")?.remove();
  const message=element("p",error.message,"error");
  message.setAttribute("role","alert");
  parent.append(message);
}
function summary(amount) {
  const row=element("div",undefined,"summary");
  row.append(element("span","К оплате"),element("strong",money(amount)));
  return row;
}
function action(label, run, secondary=false) {
  const button=element("button",label,"button" + (secondary?" secondary":""));
  button.type="button";
  button.onclick=async () => {
    const host=button.parentElement;
    const controls=[...host.querySelectorAll("button")];
    controls.forEach(b=>b.disabled=true);
    try { await run(); } catch(e) { showError(body,e); }
    finally {controls.forEach(b=>b.disabled=false);}
  };
  return button;
}
function startCheckout(service) {
  page("Оформление заказа",service.name);
  body.append(element("p",service.description,"dialog-note"),summary(service.price));
  const form=element("form");
  const label=element("label","Электронная почта","field");
  const email=element("input");
  email.type="email";email.autocomplete="email";email.placeholder="name@example.ru";email.required=true;email.maxLength=254;
  label.append(email);
  const methods = element("fieldset", undefined, "payment-methods");
  methods.append(element("legend", "Способ оплаты"));
  if (catalog.mode === "demo") {
    for (const [value, caption] of [["card", "Карта"], ["sbp", "СБП по QR-коду"]]) {
      const option = element("label");
      const radio = element("input");
      radio.type = "radio";
      radio.name = "method";
      radio.value = value;
      radio.checked = value === "card";
      option.append(radio, caption);
      methods.append(option);
    }
  }
  const note=catalog.mode==="demo" ? "Демонстрационная оплата. Деньги не списываются." : "Для оплаты картой вы перейдёте на защищённую страницу ЮKassa.";
  const submit=element("button","Перейти к оплате","button");
  submit.type="submit";
  form.append(label);
  if (catalog.mode === "demo") form.append(methods);
  form.append(element("p",note,"dialog-note"),submit);
  body.append(form);
  let requestId=crypto.randomUUID();
  email.oninput=()=>{requestId=crypto.randomUUID();};
  methods.onchange = () => {
    requestId = crypto.randomUUID();
    submit.textContent = form.elements.method.value === "sbp" ? "Показать QR-код" : "Перейти к оплате";
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    submit.disabled=true;email.readOnly=true;
    try {
      const method = form.elements.method?.value || "card";
      methods.disabled = true;
      const order=await api("/api/orders",{serviceId:service.id,email:email.value.trim(),requestId,method});
      history.replaceState(null,"","/?order="+encodeURIComponent(order.id));
      if (order.mode==="yookassa" && order.confirmationUrl && order.status==="pending") location.assign(order.confirmationUrl);
      else displayOrder(order);
    } catch (e) {showError(form,e);}
    finally{submit.disabled=false;email.readOnly=false;methods.disabled=false;}
  };
}
function qrCode(matrix) {
  const canvas = element("canvas", undefined, "sbp-code");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Демонстрационный QR-код СБП");
  const scale = 8;
  const margin = 4;
  canvas.width = canvas.height = (matrix.length + 2 * margin) * scale;
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#102730";
  matrix.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) context.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
  }));
  return canvas;
}

function displayOrder(order) {
  const path="/api/orders/"+encodeURIComponent(order.id);
  if (order.status==="pending" && order.mode==="demo") {
    const sbp = order.method === "sbp";
    page(sbp ? "СБП · Демонстрация" : "Демонстрационная оплата",order.serviceName);
    if (sbp) {
      body.append(qrCode(order.qr), summary(order.amount), element("p",
        "Отсканируйте код камерой телефона, чтобы увидеть номер заказа и сумму. Для имитации оплаты нажмите кнопку ниже. Деньги не списываются.", "dialog-note"));
    } else {
      const card=element("div",undefined,"demo-card");
      card.append(element("span","Тестовая банковская карта"),element("strong","••••   ••••   ••••   4242"));
      body.append(card,summary(order.amount),element("p","Подтвердите платёж тестовой картой. Средства не списываются.","dialog-note"));
    }
    const buttons=element("div",undefined,"actions");
    const finish=async outcome=>displayOrder(await api(path+"/demo",{outcome}));
    const payLabel = sbp ? "Подтвердить оплату по СБП" : "Оплатить " + money(order.amount);
    buttons.append(action(payLabel,()=>finish("succeeded")),action("Отменить платёж",()=>finish("canceled"),true));
    body.append(buttons);
    return;
  }
  const paid=order.status==="succeeded", canceled=order.status==="canceled";
  page(order.mode==="demo" ? "Демонстрационный заказ" : "Заказ услуги",paid?"Оплата прошла":canceled?"Платёж отменён":"Ожидаем подтверждения");
  body.append(element("p",order.serviceName+" · "+money(order.amount)),element("p","Номер заказа "+order.id,"reference"));
  if (paid) {
    const address = "support.prv@prv.pspu";
    const link = element("a", address, "support-email");
    link.href = "mailto:" + address + "?subject=" + encodeURIComponent("Вопрос по заказу № " + order.id);
    const note = element("p", undefined, "dialog-note");
    note.append("Если у вас есть вопросы по заказу, напишите в поддержку на ", link, " и укажите номер заказа.");
    body.append(note);
  }
  if (order.mode==="demo" && paid) body.append(element("p","Тестовая операция завершена. Деньги не списаны.","dialog-note"));
  const actions=element("div",undefined,"actions");
  if (!paid && !canceled) {
    if(order.confirmationUrl) actions.append(action("Продолжить оплату",()=>location.assign(order.confirmationUrl)));
    actions.append(action("Проверить статус",async()=>displayOrder(await api(path)),true));
  } else actions.append(action("Вернуться к услугам",()=>dialog.close()));
  body.append(actions);
}
dialog.querySelector(".close").onclick=()=>dialog.close();
dialog.addEventListener("close",()=>{
  if(new URLSearchParams(location.search).has("order")) history.replaceState(null,"","/#services");
});
async function restoreOrder() {
  const id=new URLSearchParams(location.search).get("order");
  if(!id) return;
  try { displayOrder(await api("/api/orders/"+encodeURIComponent(id))); }
  catch(e) {page("Заказ услуги","Не удалось открыть заказ");showError(body,e);body.append(action("Повторить",restoreOrder));}
}
loadCatalog();
restoreOrder();
