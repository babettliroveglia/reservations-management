// The guest's own booking: /prenotazione?t=<token>. Shows the details and lets them cancel.
(() => {
  const box = document.getElementById('booking');
  const params = new URLSearchParams(location.search);
  const token = params.get('t') ?? '';
  const isNew = params.has('nuova');
  const { t, locale, withLang, headers } = window.I18N;
  const euro = cents => (cents / 100).toLocaleString(locale, { style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 ? 2 : 0 });
  const longDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const languageName = code => { try { return (new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code).replace(/^\p{L}/u, c => c.toUpperCase()); } catch { return code; } };
  const el = (tag, attrs = {}, text) => { const e = Object.assign(document.createElement(tag), attrs); if (text != null) e.textContent = text; return e; };

  // The link without "nuova", so a reload doesn't show "booking confirmed" again.
  if (isNew) history.replaceState(null, '', withLang(`/prenotazione?t=${token}`));
  const link = `${location.origin}${withLang(`/prenotazione?t=${token}`)}`;
  document.getElementById('new-booking').href = withLang('/');
  document.getElementById('title').textContent = t('yourBooking'); // prenotazione.js sets this heading, not i18n.js

  function render(b) {
    box.innerHTML = '';
    const cancelled = b.status === 'cancelled';
    document.getElementById('title').textContent = t(cancelled ? 'cancelledTitle' : isNew ? 'confirmedTitle' : 'yourBooking');
    if (cancelled) box.appendChild(el('p', { className: 'message error' }, t('isCancelled')));
    else if (isNew) box.appendChild(el('p', { className: 'message ok' }, t('thanks')));

    const people = [t(b.adults === 1 ? 'adult' : 'adultsN', { n: b.adults })];
    if (b.teens) people.push(t(b.teens === 1 ? 'teen' : 'teensN', { n: b.teens }));
    if (b.children) people.push(t(b.children === 1 ? 'child' : 'childrenN', { n: b.children }));
    const dl = el('dl', { className: 'summary' });
    for (const [k, v] of [
      [t('tasting'), b.tasting], [t('visitLanguage'), languageName(b.language)], [t('day'), longDate(b.date)], [t('time'), b.time], [t('people'), people.join(', ')],
      [t('totalLabel'), t('payAtWinery', { price: euro(b.price_cents) })], [t('name'), b.name], [t('email'), b.email], [t('phone'), b.phone],
      ...(b.notes ? [[t('notesLabel'), b.notes]] : []),
    ]) { dl.appendChild(el('dt', {}, k)); dl.appendChild(el('dd', {}, v)); }
    box.appendChild(dl);

    if (!cancelled) {
      const notice = el('div', { className: 'notice' });
      notice.appendChild(el('p', { style: 'margin:0' }, t('keepLink')));
      const copy = el('div', { className: 'copy' });
      const input = el('input', { type: 'text', readOnly: true, value: link, ariaLabel: t('bookingLink') });
      const btn = el('button', { type: 'button', className: 'btn secondary' }, t('copy'));
      btn.addEventListener('click', async () => {
        // Inside the website's frame, browsers may refuse the clipboard API: then copy the selected
        // text the older way, which works there. Only say "Copiato" if one of them did copy.
        let copied = false;
        try { await navigator.clipboard.writeText(link); copied = true; } catch {
          input.focus(); input.select();
          try { copied = document.execCommand('copy'); } catch { copied = false; }
        }
        btn.textContent = t(copied ? 'copied' : 'copy');
        if (!copied) { input.focus(); input.select(); hint.hidden = false; }
      });
      const hint = el('p', { className: 'hint', hidden: true }, t('copyByHand'));
      copy.append(input, btn);
      notice.append(copy, hint);
      box.appendChild(notice);
      box.appendChild(howToFindUs());
    }

    if (b.cancellable) {
      const p = el('p', { style: 'margin-top:20px' });
      const cancel = el('button', { type: 'button', className: 'btn secondary', id: 'cancel' }, t('cancel'));
      cancel.addEventListener('click', () => confirmCancel(p, cancel));
      p.appendChild(cancel);
      box.appendChild(p);
    }
  }

  // Località Roveglia 1, not Roveglia Nuova 1 (a different place). Both maps search for this text: with
  // the winery's name first, Google and Apple open the winery's own listing; the bare address puts
  // Google's pin about 700 m north, by another winery (checked 2026-11-22).
  function howToFindUs() {
    const place = 'Tenuta Roveglia, Località Roveglia 1, 25010 Pozzolengo BS';
    const q = encodeURIComponent(place);
    const section = el('section', { className: 'where' });
    const h = el('h2', { id: 'where-title' }, t('findUs'));
    section.setAttribute('aria-labelledby', 'where-title');
    const maps = el('p', { className: 'maps' });
    for (const [name, href] of [['Google Maps', `https://maps.google.com/?q=${q}`], ['Apple Maps', `https://maps.apple.com/?q=${q}`]]) {
      maps.appendChild(el('a', { className: 'btn secondary', href, target: '_blank', rel: 'noopener' }, name));
    }
    section.append(h, el('p', {}, 'Tenuta Roveglia, Località Roveglia 1, 25010 Pozzolengo (BS)'), maps);
    return section;
  }

  function confirmCancel(p, cancel) {
    cancel.remove();
    p.appendChild(el('span', {}, t('reallyCancel')));
    const yes = el('button', { type: 'button', className: 'btn', id: 'confirm-cancel' }, t('yesCancel'));
    const no = el('button', { type: 'button', className: 'btn secondary', style: 'margin-left:8px' }, t('no'));
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      const res = await fetch(`/api/bookings/${token}/cancel`, { method: 'POST', headers });
      const body = await res.json().catch(() => ({}));
      if (res.ok) render(body);
      else { p.textContent = body.error || t('error'); p.className = 'message error'; }
    });
    no.addEventListener('click', () => load());
    p.append(yes, no);
  }

  async function load() {
    if (!/^[0-9a-f]{32}$/.test(token)) { showNotFound(); return; }
    const res = await fetch(`/api/bookings/${token}`, { headers });
    if (res.status === 404) { showNotFound(); return; }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { box.textContent = body.error || t('error'); return; }
    render(body);
  }

  function showNotFound() {
    document.getElementById('title').textContent = t('notFoundTitle');
    box.innerHTML = '';
    box.appendChild(el('p', {}, t('notFound')));
  }

  load();
})();
