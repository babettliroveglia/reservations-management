// Staff admin: bookings, closures, settings. The admin Worker checks the Cloudflare Access login on every request.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, attrs = {}, text) => { const e = Object.assign(document.createElement(tag), attrs); if (text != null) e.textContent = text; return e; };
  const euro = cents => (cents / 100).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
  const longDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const langName = code => { try { return (new Intl.DisplayNames(['it'], { type: 'language' }).of(code) ?? code).replace(/^\p{L}/u, c => c.toUpperCase()); } catch { return code; } };
  const langTag = code => el('span', { className: 'lang-tag', title: langName(code) }, code.toUpperCase());
  const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Errore ${res.status}`);
    return data;
  }

  function message(id, text, kind) {
    $(id).innerHTML = '';
    if (text) $(id).appendChild(el('p', { className: `msg ${kind}` }, text));
  }

  // Tabs
  const TABS = ['bookings', 'calendar', 'availability', 'closures', 'settings'];
  for (const name of TABS) {
    $(`tab-${name}`).addEventListener('click', () => {
      for (const other of TABS) {
        $(`tab-${other}`).setAttribute('aria-selected', String(other === name));
        $(`panel-${other}`).hidden = other !== name;
      }
      if (name === 'calendar') loadCalendar();
      if (name === 'availability') loadAvailability();
      if (name === 'closures') loadClosures();
      if (name === 'settings') loadSettings();
    });
  }

  // Bookings
  const state = { me: null, bookings: [] };
  const people = b => [`${b.adults} ad.`, b.teens ? `${b.teens} rag.` : '', b.children ? `${b.children} bamb.` : ''].filter(Boolean).join(', ');
  const peopleLong = b => [
    `${b.adults} ${b.adults === 1 ? 'adulto' : 'adulti'}`,
    b.teens ? `${b.teens} ${b.teens === 1 ? 'ragazzo' : 'ragazzi'} (13–17)` : '',
    b.children ? `${b.children} ${b.children === 1 ? 'bambino' : 'bambini'} (0–12)` : '',
  ].filter(Boolean).join(', ');
  const stamp = iso => iso ? new Date(iso).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Rome' }) : '';

  async function loadBookings() {
    const box = $('bookings');
    box.textContent = 'Caricamento…';
    try { ({ bookings: state.bookings } = await api(`/api/bookings?from=${$('from').value}&to=${$('to').value}`)); }
    catch (err) { box.textContent = err.message; return; }
    renderBookings();
  }

  function renderBookings() {
    const box = $('bookings');
    const q = $('search').value.trim().toLowerCase();
    let bookings = state.bookings;
    if (!$('show-cancelled').checked) bookings = bookings.filter(b => b.status === 'confirmed');
    if (q) bookings = bookings.filter(b => [b.name, b.email, b.phone, b.notes].join(' ').toLowerCase().includes(q));
    box.innerHTML = '';
    if (!bookings.length) { box.appendChild(el('p', { className: 'empty' }, q ? 'Nessuna prenotazione trovata.' : 'Nessuna prenotazione in questo periodo.')); return; }

    const groups = new Map();
    for (const b of bookings) {
      const key = `${b.date} ${b.time}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(b);
    }
    for (const [key, list] of groups) {
      const [date, time] = key.split(' ');
      const total = list.filter(b => b.status === 'confirmed').reduce((n, b) => n + b.guests, 0);
      const h = el('h2', { className: 'day' }, `${longDate(date)}, ${time} `);
      h.appendChild(el('span', { className: 'slot' }, `· ${total} ospiti`));
      box.appendChild(h);
      const table = el('table');
      table.innerHTML = '<thead><tr><th>Nome</th><th>Degustazione</th><th>Ospiti</th><th>Contatti</th><th>Note</th><th>Totale</th><th></th></tr></thead>';
      const tbody = el('tbody');
      for (const b of list) {
        const tr = el('tr', { className: b.status });
        const nameCell = el('td');
        const open = el('button', { type: 'button', className: 'open', title: 'Apri la prenotazione' }, b.name);
        open.addEventListener('click', () => showBooking(b.id));
        nameCell.appendChild(open);
        tr.appendChild(nameCell);
        for (const v of [`${b.language.toUpperCase()} · ${b.tasting_name}`, people(b), [b.email, b.phone].filter(Boolean).join('\n'), b.notes, euro(b.price_cents)]) {
          tr.appendChild(el('td', { style: 'white-space:pre-line' }, v));
        }
        const actions = el('td');
        const cell = el('div', { className: 'actions-cell' });
        if (b.status === 'confirmed') {
          const edit = el('button', { type: 'button', className: 'secondary' }, 'Modifica');
          edit.addEventListener('click', () => editBooking(b));
          cell.appendChild(edit);
          cell.appendChild(cancelButton(b, 'Annulla', loadBookings));
        } else {
          cell.textContent = b.cancelled_by === 'guest' ? 'annullata dal cliente' : `annullata da ${b.cancelled_by ?? ''}`;
        }
        actions.appendChild(cell);
        tr.appendChild(actions);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      const wrap = el('div', { className: 'table-wrap' });
      wrap.appendChild(table);
      box.appendChild(wrap);
    }
  }

  /** A cancel button that asks once more before cancelling. */
  function cancelButton(b, label, after) {
    const cancel = el('button', { type: 'button', className: 'link' }, label);
    cancel.addEventListener('click', async () => {
      if (cancel.dataset.armed !== '1') { cancel.dataset.armed = '1'; cancel.textContent = 'Conferma annullamento'; return; }
      try { await api(`/api/bookings/${b.id}/cancel`, 'POST', {}); after(); }
      catch (err) { cancel.textContent = err.message; }
    });
    return cancel;
  }

  // Booking details and editing, in a dialog
  const dialog = $('booking-dialog');
  $('dialog-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.dataset.changed === '1') { if ($('panel-calendar').hidden) loadBookings(); else loadCalendar(); loadProblems(); }
    dialog.dataset.changed = '';
  });

  async function showBooking(id) {
    let b;
    try { b = await api(`/api/bookings/${id}`); } catch (err) { alertInList(err.message); return; }
    $('booking-form').hidden = true;
    const view = $('dialog-view');
    view.hidden = false;
    view.innerHTML = '';
    $('dialog-title').textContent = `${b.name}`;
    const badge = el('span', { className: `badge ${b.status}` }, b.status === 'confirmed' ? 'confermata' : 'annullata');
    view.appendChild(badge);

    const dl = el('dl', { className: 'details' });
    const row = (label, value) => { if (value == null || value === '') return; dl.appendChild(el('dt', {}, label)); const dd = el('dd'); if (value instanceof Node) dd.appendChild(value); else dd.textContent = value; dl.appendChild(dd); };
    row('Degustazione', b.tasting_name);
    row('Lingua della visita', langName(b.language));
    row('Quando', `${longDate(b.date)}, ore ${b.time}`);
    row('Ospiti', peopleLong(b));
    row('Totale', `${euro(b.price_cents)} · da pagare in cantina`);
    row('Email', b.email ? el('a', { href: `mailto:${b.email}` }, b.email) : '');
    row('Telefono', b.phone ? el('a', { href: `tel:${b.phone.replace(/[^\d+]/g, '')}` }, b.phone) : '');
    row('Note', b.notes);
    row('Prenotata', `${stamp(b.created_at)} · ${b.created_by ? `inserita da ${b.created_by}` : 'online dal cliente'}`);
    if (b.updated_at) row('Modificata', `${stamp(b.updated_at)} da ${b.updated_by}`);
    if (b.status === 'cancelled') row('Annullata', `${stamp(b.cancelled_at)} ${b.cancelled_by === 'guest' ? 'dal cliente' : `da ${b.cancelled_by}`}`);
    if (state.me.publicUrl) {
      const box = el('div', { className: 'linkbox' });
      const input = el('input', { type: 'text', readOnly: true, value: `${state.me.publicUrl}/prenotazione?t=${b.token}` });
      input.setAttribute('aria-label', 'Link del cliente');
      const copy = el('button', { type: 'button', className: 'secondary' }, 'Copia');
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(input.value); copy.textContent = 'Copiato'; } catch { input.select(); }
      });
      box.append(input, copy);
      row('Link del cliente', box);
    }
    view.appendChild(dl);

    if (b.status === 'confirmed') {
      const actions = el('div', { className: 'actions' });
      const edit = el('button', { type: 'button' }, 'Modifica');
      edit.addEventListener('click', () => editBooking(b));
      actions.append(edit, cancelButton(b, 'Annulla la prenotazione', () => { dialog.dataset.changed = '1'; showBooking(b.id); }));
      view.appendChild(actions);
    }
    if (!dialog.open) dialog.showModal();
  }

  function alertInList(text) {
    $('bookings').prepend(el('p', { className: 'msg error' }, text));
  }

  // The form, for a new booking (b = null) or to change one.
  let editing = null;
  function fillTimes(selected) {
    const times = [...new Set([...state.me.slotTimes, ...(selected ? [selected] : [])])].sort();
    $('f-time').innerHTML = '';
    for (const t of times) $('f-time').add(new Option(t, t));
    $('f-time').value = selected ?? times[0];
  }

  function updatePrice() {
    const t = state.me.tastings.find(x => x.id === $('f-tasting').value);
    if (!t) { $('f-price').textContent = ''; return; }
    const adultsOnly = t.teen_discount_pct == null;
    for (const id of ['f-teens', 'f-children']) {
      $(id).disabled = adultsOnly;
      if (adultsOnly) $(id).value = 0;
    }
    $('f-adults').min = t.min_adults; $('f-adults').max = t.max_adults;
    const a = Number($('f-adults').value) || 0, r = Number($('f-teens').value) || 0;
    const teen = adultsOnly ? 0 : Math.round(t.price_adult_cents * (100 - t.teen_discount_pct) / 100);
    $('f-price').textContent = `Totale ${euro(a * t.price_adult_cents + r * teen)} · adulti da ${t.min_adults} a ${t.max_adults}`
      + (adultsOnly ? ' · solo adulti' : ` · ragazzi ${t.teen_discount_pct}% di sconto, bambini gratis`);
  }

  /** b: the booking to change, or null for a new one (on `date`, if given). */
  function editBooking(b, date = '') {
    editing = b;
    $('dialog-view').hidden = true;
    const form = $('booking-form');
    form.hidden = false;
    message('form-message', '');
    $('dialog-title').textContent = b ? `Modifica: ${b.name}` : 'Nuova prenotazione';
    $('f-tasting').innerHTML = '';
    for (const t of state.me.tastings) $('f-tasting').add(new Option(`${t.name} (${euro(t.price_adult_cents)})`, t.id));
    $('f-tasting').value = b ? b.tasting_id : state.me.tastings[0].id;
    $('f-language').innerHTML = '';
    for (const code of state.me.languages) $('f-language').add(new Option(langName(code), code));
    $('f-language').value = b ? b.language : 'it';
    $('f-date').value = b ? b.date : date;
    $('f-date').min = b && b.date < state.me.today ? b.date : state.me.today;
    fillTimes(b?.time);
    $('f-adults').value = b ? b.adults : 2;
    $('f-teens').value = b ? b.teens : 0;
    $('f-children').value = b ? b.children : 0;
    for (const f of ['name', 'email', 'phone', 'notes']) $(`f-${f}`).value = b ? b[f] : '';
    $('f-save').textContent = b ? 'Salva le modifiche' : 'Crea la prenotazione';
    $('f-save').disabled = false;
    updatePrice();
    if (!dialog.open) dialog.showModal();
    $(b || date ? 'f-tasting' : 'f-date').focus();
  }

  for (const id of ['f-tasting', 'f-adults', 'f-teens', 'f-children']) $(id).addEventListener('input', updatePrice);
  $('f-cancel').addEventListener('click', () => { if (editing) showBooking(editing.id); else dialog.close(); });
  $('new-booking').addEventListener('click', () => editBooking(null));

  // Calendar: a month, Monday first. Each day shows guests booked / places at each start time.
  const cal = { month: '', selected: '', capacity: 0 };
  const monthTitle = m => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const shiftMonth = (m, n) => { const d = new Date(`${m}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  const mondayIndex = d => (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7;
  const level = (guests, capacity) => guests >= capacity ? 'full' : guests >= capacity * .75 ? 'l3' : guests >= capacity / 2 ? 'l2' : guests > 0 ? 'l1' : '';

  async function loadCalendar() {
    if (!cal.month) cal.month = state.me.today.slice(0, 7);
    const first = `${cal.month}-01`;
    const from = addDays(first, -mondayIndex(first));
    const last = addDays(`${shiftMonth(cal.month, 1)}-01`, -1);
    const to = addDays(last, 6 - mondayIndex(last));
    $('cal-title').textContent = monthTitle(cal.month);
    const box = $('calendar');
    let data;
    try { data = await api(`/api/calendar?from=${from}&to=${to}`); } catch (err) { box.textContent = err.message; return; }
    cal.capacity = data.capacity;
    cal.days = data.days;
    const table = el('table', { className: 'cal' });
    table.innerHTML = `<thead><tr>${['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map(d => `<th scope="col">${d}</th>`).join('')}</tr></thead>`;
    const tbody = el('tbody');
    let tr;
    data.days.forEach((day, i) => {
      if (i % 7 === 0) { tr = el('tr'); tbody.appendChild(tr); }
      tr.appendChild(dayCell(day));
    });
    table.appendChild(tbody);
    box.innerHTML = '';
    box.appendChild(table);
    if (cal.selected) showDay(cal.selected);
  }

  function dayCell(day) {
    const td = el('td');
    const classes = [];
    if (!day.date.startsWith(cal.month)) classes.push('outside');
    if (day.date === state.me.today) classes.push('today');
    if (day.date < state.me.today) classes.push('past');
    if (day.closed) classes.push('closed');
    td.className = classes.join(' ');
    const btn = el('button', { type: 'button', className: 'cal-day-btn' });
    btn.dataset.date = day.date;
    btn.setAttribute('aria-pressed', String(day.date === cal.selected));
    btn.appendChild(el('span', { className: 'cal-num' }, String(Number(day.date.slice(8)))));
    const said = [longDate(day.date)];
    if (day.closed) { btn.appendChild(el('span', { className: 'cal-closed' }, day.closed)); said.push(`chiuso: ${day.closed}`); }
    let guests = 0, bookings = 0, places = 0;
    for (const s of day.slots) {
      guests += s.guests; bookings += s.bookings; places += cal.capacity * s.guides.length;
      btn.appendChild(el('span', { className: 'cal-time cal-slot-line' }, s.time));
      const parts = [`${s.time}:`];
      for (const v of s.visits) {
        const line = el('span', { className: `cal-visit cal-slot ${v.guide ? level(v.guests, cal.capacity) : 'none'}` });
        line.append(el('span', {}, `${v.language.toUpperCase()}${v.guide ? '' : ' ⚠'}`), el('span', {}, `${v.guests}/${cal.capacity}`));
        btn.appendChild(line);
        parts.push(`visita in ${langName(v.language)}, ${v.guests} ospiti su ${cal.capacity}${v.guide ? '' : ', senza guida'}`);
      }
      const free = s.guides.length - (s.visits.length - s.unassigned);
      if (!day.closed && free > 0) btn.appendChild(el('span', { className: 'cal-guides cal-slot-line' }, free === 1 ? '1 guida libera' : `${free} guide libere`));
      if (!day.closed && !s.guides.length && !s.visits.length) btn.appendChild(el('span', { className: 'cal-guides cal-slot-line' }, 'nessuna guida'));
      parts.push(s.guides.length ? `${free} ${free === 1 ? 'guida libera' : 'guide libere'}` : 'nessuna guida');
      said.push(parts.join(' '));
    }
    // On a phone only the day's total shows: guests / places at all its times.
    if (day.slots.length) btn.appendChild(el('span', { className: `cal-total cal-slot ${places ? level(guests, places) : ''}` }, places ? `${guests}/${places}` : '–'));
    said.push(bookings === 1 ? '1 prenotazione' : `${bookings} prenotazioni`);
    btn.setAttribute('aria-label', said.join('; '));
    btn.addEventListener('click', () => {
      cal.selected = day.date;
      for (const b of $('calendar').querySelectorAll('.cal-day-btn')) b.setAttribute('aria-pressed', String(b.dataset.date === day.date));
      showDay(day.date);
    });
    td.appendChild(btn);
    return td;
  }

  /** Under the calendar: one day's bookings, by start time. */
  async function showDay(date) {
    const box = $('cal-day');
    box.innerHTML = '';
    let bookings;
    try { ({ bookings } = await api(`/api/bookings?from=${date}&to=${date}`)); } catch (err) { box.textContent = err.message; return; }
    bookings = bookings.filter(b => b.status === 'confirmed');
    const day = cal.days?.find(d => d.date === date);
    box.appendChild(el('h2', {}, longDate(date)));
    if (date >= state.me.today) {
      const add = el('button', { type: 'button', className: 'secondary' }, '+ Nuova prenotazione in questo giorno');
      add.addEventListener('click', () => editBooking(null, date));
      box.appendChild(add);
    }
    const slots = day?.slots ?? [];
    if (!bookings.length && !slots.some(s => s.guides.length)) { box.appendChild(el('p', { className: 'empty' }, 'Nessuna prenotazione e nessuna guida disponibile.')); return; }
    for (const s of slots) {
      if (!s.visits.length && !s.guides.length) continue;
      const guideList = s.guides.map(g => `${g.name} (${g.languages.map(l => l.toUpperCase()).join(', ')})`).join(', ');
      box.appendChild(el('p', { className: 'slot-head' }, `${s.time} · ${s.guests} ospiti · guide disponibili: ${guideList || 'nessuna'}`));
      for (const v of s.visits) {
        const head = el('p', { className: 'visit-head' });
        head.append(langTag(v.language), `Visita in ${langName(v.language)} · ${v.guests} ospiti su ${cal.capacity} · `);
        head.appendChild(v.guide ? el('span', {}, `guida: ${v.guideName}`) : el('span', { className: 'warning' }, '⚠ nessuna guida libera che parli questa lingua: spostare o annullare'));
        box.appendChild(head);
        const ul = el('ul');
        for (const b of bookings.filter(b => v.bookingIds.includes(b.id))) {
          const li = el('li');
          const open = el('button', { type: 'button', className: 'open', title: 'Apri la prenotazione' }, b.name);
          open.addEventListener('click', () => showBooking(b.id));
          li.append(open, el('span', {}, b.tasting_name), el('span', {}, people(b)));
          const contact = [b.phone, b.email].filter(Boolean).join(' · ');
          if (contact) li.appendChild(el('span', { className: 'muted' }, contact));
          if (b.notes) li.appendChild(el('span', { className: 'muted' }, b.notes));
          ul.appendChild(li);
        }
        box.appendChild(ul);
      }
      const offered = Object.entries(s.offer).filter(([, n]) => n > 0).map(([l, n]) => `${l.toUpperCase()} ${n}`);
      if (offered.length) box.appendChild(el('p', { className: 'hint' }, `Ancora prenotabile: ${offered.join(' · ')} posti`));
    }
  }

  $('cal-prev').addEventListener('click', () => { cal.month = shiftMonth(cal.month, -1); loadCalendar(); });
  $('cal-next').addEventListener('click', () => { cal.month = shiftMonth(cal.month, 1); loadCalendar(); });
  $('cal-today').addEventListener('click', () => { cal.month = state.me.today.slice(0, 7); cal.selected = state.me.today; loadCalendar(); });

  $('booking-form').addEventListener('submit', async e => {
    e.preventDefault();
    message('form-message', '');
    const body = {
      tasting: $('f-tasting').value, language: $('f-language').value, date: $('f-date').value, time: $('f-time').value,
      adults: Number($('f-adults').value) || 0, teens: Number($('f-teens').value) || 0, children: Number($('f-children').value) || 0,
      name: $('f-name').value, email: $('f-email').value, phone: $('f-phone').value, notes: $('f-notes').value,
    };
    if (!body.date) { message('form-message', 'Scegli il giorno.', 'error'); $('f-date').focus(); return; }
    $('f-save').disabled = true;
    try {
      const saved = editing ? await api(`/api/bookings/${editing.id}`, 'PUT', body) : await api('/api/bookings', 'POST', body);
      dialog.dataset.changed = '1';
      await showBooking(saved.id);
    } catch (err) {
      message('form-message', err.message, 'error');
      $('f-save').disabled = false;
    }
  });

  // Closures
  async function loadClosures() {
    const list = $('closures');
    list.innerHTML = '';
    let closures;
    try { ({ closures } = await api('/api/closures')); } catch (err) { list.textContent = err.message; return; }
    if (!closures.length) { list.appendChild(el('li', { className: 'empty' }, 'Nessuna chiusura straordinaria in programma.')); return; }
    for (const c of closures) {
      const li = el('li');
      li.appendChild(el('span', {}, `${longDate(c.date)}${c.reason ? ` — ${c.reason}` : ''}`));
      const remove = el('button', { type: 'button', className: 'link' }, 'Riapri');
      remove.addEventListener('click', async () => {
        try { await api(`/api/closures/${c.date}`, 'DELETE', {}); loadClosures(); } catch (err) { message('closure-message', err.message, 'error'); }
      });
      li.appendChild(remove);
      list.appendChild(li);
    }
  }

  $('closure-form').addEventListener('submit', async e => {
    e.preventDefault();
    const date = $('closure-date').value;
    try {
      const { bookingsOnThatDay } = await api(`/api/closures/${date}`, 'PUT', { reason: $('closure-reason').value });
      message('closure-message', bookingsOnThatDay
        ? `Giorno chiuso. Attenzione: ci sono già ${bookingsOnThatDay} prenotazioni in quel giorno, da gestire a parte.`
        : 'Giorno chiuso.', bookingsOnThatDay ? 'error' : 'ok');
      $('closure-form').reset();
      loadClosures();
    } catch (err) { message('closure-message', err.message, 'error'); }
  });

  // The shared Google calendar
  function showGcal(s) {
    const when = s.lastSync ? stamp(s.lastSync) : 'mai';
    $('gcal-status').textContent = !s.configured
      ? 'Non ancora collegato: vedi doc/google-calendar.md.'
      : !s.calendarId
        ? 'Collegato a Google; il calendario non è ancora stato creato.'
        : `Calendario: ${s.calendarId}${s.owner ? `, condiviso con ${s.owner}` : ''}. Ultimo aggiornamento: ${when}.${s.lastError ? ` Ultimo errore: ${s.lastError}` : ''}`;
    $('gcal-setup-form').hidden = !(s.configured && !s.calendarId);
    $('gcal-sync').hidden = !s.calendarId;
    $('gcal-sync').disabled = !s.calendarId;
  }
  $('gcal-setup-form').addEventListener('submit', async e => {
    e.preventDefault();
    message('gcal-message', '');
    const button = e.submitter;
    button.disabled = true;
    try {
      const r = await api('/api/gcal/setup', 'POST', { owner: $('gcal-owner').value.trim() });
      showGcal(r);
      message('gcal-message', `Calendario creato e condiviso; ${r.updated} orari inviati.`, 'ok');
    } catch (err) { message('gcal-message', err.message, 'error'); loadGcal(); }
    finally { button.disabled = false; }
  });
  async function loadGcal() {
    try { showGcal(await api('/api/gcal')); } catch (err) { $('gcal-status').textContent = err.message; }
  }
  $('gcal-sync').addEventListener('click', async () => {
    message('gcal-message', '');
    $('gcal-sync').disabled = true;
    try {
      const r = await api('/api/gcal/sync', 'POST', {});
      showGcal(r);
      message('gcal-message', `Sincronizzato: ${r.updated} orari aggiornati, ${r.removed} tolti.`, 'ok');
    } catch (err) { message('gcal-message', err.message, 'error'); loadGcal(); }
  });

  // Settings
  async function loadSettings() {
    loadGcal();
    try {
      const s = await api('/api/settings');
      $('slot-times').value = s.slotTimes.join(', ');
      $('slot-capacity').value = s.slotCapacity;
      $('horizon-days').value = s.horizonDays;
      $('max-party').value = s.maxParty;
      $('notice-minutes').value = s.noticeMinutes;
    } catch (err) { message('settings-message', err.message, 'error'); }
  }

  $('settings-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/settings', 'PUT', {
        slotTimes: $('slot-times').value.split(',').map(t => t.trim()).filter(Boolean),
        slotCapacity: Number($('slot-capacity').value),
        horizonDays: Number($('horizon-days').value),
        maxParty: Number($('max-party').value),
        noticeMinutes: Number($('notice-minutes').value),
      });
      message('settings-message', 'Impostazioni salvate.', 'ok');
      loadSettings();
      state.me = await api('/api/me');
    } catch (err) { message('settings-message', err.message, 'error'); }
  });

  // Visits left without a guide: shown above every tab until someone sorts them out.
  async function loadProblems() {
    const box = $('problems');
    let list;
    try { ({ withoutGuide: list } = await api('/api/problems')); } catch { return; }
    box.innerHTML = '';
    if (!list.length) return;
    const p = el('p', { className: 'msg error' });
    const what = list.slice(0, 5).map(v => `${longDate(v.date)} ${v.time}, ${langName(v.language)} (${v.guests} ospiti)`).join('; ');
    p.append(`⚠ ${list.length === 1 ? '1 visita è' : `${list.length} visite sono`} senza guida: ${what}${list.length > 5 ? '…' : ''}. Spostate o annullate le prenotazioni, o trovate una guida.`);
    const go = el('button', { type: 'button', className: 'secondary' }, 'Vedi nel calendario');
    go.addEventListener('click', () => { cal.month = list[0].date.slice(0, 7); cal.selected = list[0].date; $('tab-calendar').click(); });
    p.appendChild(go);
    box.appendChild(p);
  }

  // Availability: languages, usual week and exceptions, for oneself or (admins) anyone.
  const WEEKDAYS = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
  const av = { email: '', person: null };

  async function loadAvailability() {
    $('person-pick').hidden = !state.me.admin;
    $('p-active-label').hidden = !state.me.admin;
    if (!av.email) av.email = state.me.email;
    if (state.me.admin) {
      const { staff } = await api('/api/staff');
      $('person').innerHTML = '';
      for (const p of staff) $('person').add(new Option(`${p.name || p.email}${p.name ? ` (${p.email})` : ''}${p.active ? '' : ' · non attiva'}`, p.email));
      $('person').value = av.email;
    }
    await loadPerson();
  }

  async function loadPerson() {
    message('availability-message', '');
    let p;
    try { p = await api(`/api/staff/${encodeURIComponent(av.email)}`); } catch (err) { message('availability-message', err.message, 'error'); return; }
    av.person = p;
    $('p-name').value = p.name;
    $('p-active').checked = p.active;
    const langs = $('p-languages');
    langs.innerHTML = '';
    for (const code of state.me.languages) {
      const label = el('label');
      label.append(el('input', { type: 'checkbox', value: code, checked: p.languages.includes(code) }), langName(code));
      langs.appendChild(label);
    }
    const times = state.me.slotTimes;
    const table = $('weekly');
    table.innerHTML = '';
    const head = el('tr');
    head.append(el('th', { scope: 'col' }, 'Giorno'), ...times.map(t => el('th', { scope: 'col' }, t)));
    const thead = el('thead'); thead.appendChild(head); table.appendChild(thead);
    const tbody = el('tbody');
    WEEKDAYS.forEach((name, i) => {
      const tr = el('tr');
      tr.appendChild(el('th', { scope: 'row' }, name));
      for (const time of times) {
        const td = el('td'); const label = el('label');
        const box = el('input', { type: 'checkbox', checked: p.weekly.some(w => w.weekday === i + 1 && w.time === time) });
        box.dataset.weekday = String(i + 1); box.dataset.time = time;
        box.setAttribute('aria-label', `${name} ${time}`);
        label.appendChild(box); td.appendChild(label); tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    $('x-time').innerHTML = '';
    $('x-time').add(new Option('Tutto il giorno', ''));
    for (const t of times) $('x-time').add(new Option(t, t));
    $('x-date').min = state.me.today;
    renderExceptions(p.exceptions);
  }

  function renderExceptions(list) {
    const ul = $('exceptions');
    ul.innerHTML = '';
    if (!list.length) { ul.appendChild(el('li', { className: 'empty' }, 'Nessuna eccezione in programma.')); return; }
    for (const x of list) {
      const li = el('li');
      li.appendChild(el('span', {}, `${longDate(x.date)}, ${x.time || 'tutto il giorno'}: ${x.available ? 'disponibile' : 'non disponibile'}${x.note ? ` — ${x.note}` : ''}`));
      const remove = el('button', { type: 'button', className: 'link' }, 'Togli');
      remove.addEventListener('click', async () => {
        try { const r = await api(`/api/staff/${encodeURIComponent(av.email)}/exceptions`, 'DELETE', { date: x.date, time: x.time }); renderExceptions(r.exceptions); loadProblems(); }
        catch (err) { message('availability-message', err.message, 'error'); }
      });
      li.appendChild(remove);
      ul.appendChild(li);
    }
  }

  $('person').addEventListener('change', () => { av.email = $('person').value; loadPerson(); });
  $('add-person').addEventListener('click', () => { $('add-person-form').hidden = !$('add-person-form').hidden; $('new-email').focus(); });
  $('add-person-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const p = await api(`/api/staff/${encodeURIComponent($('new-email').value.trim().toLowerCase())}`, 'PUT', { name: $('new-name').value, languages: [], active: true });
      av.email = p.email;
      $('add-person-form').reset(); $('add-person-form').hidden = true;
      await loadAvailability();
      message('availability-message', 'Persona aggiunta: scegliete le lingue e la settimana tipo.', 'ok');
    } catch (err) { message('availability-message', err.message, 'error'); }
  });
  $('person-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api(`/api/staff/${encodeURIComponent(av.email)}`, 'PUT', {
        name: $('p-name').value,
        languages: [...$('p-languages').querySelectorAll('input:checked')].map(i => i.value),
        ...(state.me.admin ? { active: $('p-active').checked } : {}),
      });
      if (state.me.admin) await loadAvailability();
      message('availability-message', 'Salvato.', 'ok');
      loadProblems();
    } catch (err) { message('availability-message', err.message, 'error'); }
  });
  $('weekly-form').addEventListener('submit', async e => {
    e.preventDefault();
    const slots = [...$('weekly').querySelectorAll('input:checked')].map(i => ({ weekday: Number(i.dataset.weekday), time: i.dataset.time }));
    try {
      await api(`/api/staff/${encodeURIComponent(av.email)}/weekly`, 'PUT', { slots });
      message('availability-message', 'Settimana tipo salvata.', 'ok');
      loadProblems();
    } catch (err) { message('availability-message', err.message, 'error'); }
  });
  $('exception-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const r = await api(`/api/staff/${encodeURIComponent(av.email)}/exceptions`, 'PUT', {
        date: $('x-date').value, time: $('x-time').value, available: $('x-available').value === '1', note: $('x-note').value,
      });
      renderExceptions(r.exceptions);
      $('exception-form').reset();
      message('availability-message', 'Eccezione aggiunta.', 'ok');
      loadProblems();
    } catch (err) { message('availability-message', err.message, 'error'); }
  });

  async function start() {
    try {
      const me = await api('/api/me');
      state.me = me;
      $('me').textContent = me.email;
      $('tab-settings').hidden = !me.admin;
      $('from').value = me.today;
      $('to').value = addDays(me.today, 30);
    } catch (err) { $('bookings').textContent = err.message; return; }
    $('range').addEventListener('submit', e => { e.preventDefault(); loadBookings(); });
    $('show-cancelled').addEventListener('change', renderBookings);
    $('search').addEventListener('input', renderBookings);
    loadBookings();
    loadProblems();
  }
  start();
})();
