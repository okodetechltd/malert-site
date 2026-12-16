// SOS → live trip → payment → rating, writing exactly what the app writes.
import {
  doc, getDoc, getDocs, setDoc, updateDoc, collection, query, where, onSnapshot, runTransaction,
  GeoPoint, Timestamp, serverTimestamp, deleteField,
} from 'firebase/firestore';
import { db, call, uploadScreenshot } from './firebase.js';
import { h, show, onLeave, toast, errMsg, busy, money, km, beep, icon } from './ui.js';
import { S, go, routeHome, activeTrip } from './main.js';

const SEARCH_SECONDS = 300;
const RIDE_LABEL = { ANY: 'Any', Motorbike: 'Motorbike', Tricycle: 'Tricycle', Car: 'Car' };
const VEHICLES = ['Motorbike', 'Tricycle', 'Car'];

function chips(options, value, onPick) {
  const wrap = h('div', { class: 'chips' });
  const paint = (v) => wrap.replaceChildren(...options.map(([val, label]) =>
    h('button', { type: 'button', class: val === v ? 'chip on' : 'chip', onclick: () => { paint(val); onPick(val); } }, label)));
  paint(value);
  return wrap;
}

async function changoAllowance() {
  try { return await call('changoAllowance'); } catch { return null; }
}
const changoCovers = (a, fare) => !!a && a.mode !== 'CLOSED' && a.status === 'APPROVED'
  && (a.remaining == null || (fare == null ? a.remaining > 0 : fare <= a.remaining + 0.001));

// ── 1. Request a ride ─────────────────────────────────────
export async function requestScreen() {
  const open = activeTrip();
  if (open) return go('trip', open.id);
  const me = S.me || {};
  const st = { pos: null, source: 'GPS', manual: '', phoneOnly: false, hospital: undefined, ride: 'ANY', pay: me.preferredPaymentMethod === 'SIKASAVE' ? 'SIKASAVE' : 'CASH', payPicked: false };
  let facilities = [], offered = [];

  const where_ = h('div', { class: 'muted' }, 'Finding your location…');
  const manualBox = h('input', { placeholder: 'A landmark near you, e.g. Adenta, near the market', hidden: true });
  manualBox.oninput = () => { st.manual = manualBox.value.trim(); };
  const hospSel = h('select', {});
  const rideBox = h('div');
  const payBox = h('div');

  const paintWhere = () => {
    if (st.phoneOnly) where_.textContent = 'The rider will call you to ask where you are.';
    else if (st.pos) where_.textContent = `Your location is found (within about ${Math.round(st.pos.acc)} m).`;
    else if (st.gpsFailed) where_.textContent = 'Could not get your location. Type a landmark below, or let the rider call you.';
  };
  const nearest = () => {
    let best = null, bestKm = Infinity;
    for (const f of facilities) {
      if (!f.accepting || !f.geo) continue;
      const d = km(st.pos, f.geo);
      if (d != null && d < bestKm) { best = f; bestKm = d; }
    }
    return best;
  };
  const paintHospitals = () => {
    if (st.hospital === undefined) {
      const care = facilities.find((f) => f.id === me.careFacilityId && f.accepting);
      st.hospitalAuto = (st.pos && nearest()) || care || null;
    }
    const sel = st.hospital === undefined ? (st.hospitalAuto ? st.hospitalAuto.id : '') : st.hospital;
    hospSel.replaceChildren(
      ...facilities.map((f) => h('option', { value: f.id, disabled: !f.accepting, selected: f.id === sel },
        f.name + (f.accepting ? (st.pos && f.geo ? ` · ${km(st.pos, f.geo).toFixed(1)} km` : '') : ' (full)'))),
      h('option', { value: '', selected: sel === '' }, 'Let the rider choose'));
  };
  hospSel.onchange = () => { st.hospital = hospSel.value; };
  const paintPay = (chango) => {
    const opts = [];
    if (changoCovers(chango, null)) {
      opts.push(['CHANGO', 'Chango']);
      if (!st.payPicked) st.pay = 'CHANGO';
    }
    opts.push(['CASH', 'Cash'], ['SIKASAVE', 'Sikasave']);
    payBox.replaceChildren(chips(opts, st.pay, (v) => { st.pay = v; st.payPicked = true; }));
  };
  const paintRide = () => rideBox.replaceChildren(chips([['ANY', 'Any'], ...offered.map((v) => [v, RIDE_LABEL[v]])], st.ride, (v) => { st.ride = v; }));

  const sendBtn = h('button', { class: 'btn danger big', type: 'button' }, 'Send alert');
  sendBtn.onclick = () => busy(sendBtn, () => send(st, facilities));

  show(h('div', { class: 'page' },
    h('button', { type: 'button', class: 'back', onclick: () => history.back() }, icon('back'), 'Back'),
    h('h1', {}, 'Request an emergency ride'),
    h('p', { class: 'muted' }, 'Everything is filled in. Change anything, then send.'),
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', {}, icon('pin'), ' Pickup')), where_, manualBox,
      h('div', { class: 'chips' },
        h('button', { type: 'button', class: 'chip', onclick: () => { manualBox.hidden = false; st.phoneOnly = false; manualBox.focus(); paintWhere(); } }, 'Type a landmark'),
        h('button', { type: 'button', class: 'chip', onclick: (e) => { st.phoneOnly = !st.phoneOnly; e.currentTarget.classList.toggle('on', st.phoneOnly); manualBox.hidden = true; paintWhere(); } }, 'Rider calls me'))),
    h('div', { class: 'card' }, h('b', {}, icon('hospital'), ' Hospital'), hospSel),
    h('div', { class: 'card' }, h('b', {}, icon('bike'), ' Ride'), rideBox),
    h('div', { class: 'card' }, h('b', {}, 'Payment'), payBox),
    sendBtn));
  paintRide(); paintPay(null); paintHospitals();

  // Location, the zone's hospitals and ride types, and Chango: in parallel.
  if (navigator.geolocation) {
    let watch = navigator.geolocation.watchPosition((p) => {
      st.pos = { latitude: p.coords.latitude, longitude: p.coords.longitude, acc: p.coords.accuracy };
      paintWhere(); paintHospitals();
      if (p.coords.accuracy < 50) { navigator.geolocation.clearWatch(watch); watch = null; }
    }, () => { st.gpsFailed = true; paintWhere(); manualBox.hidden = false; }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
    onLeave(() => watch != null && navigator.geolocation.clearWatch(watch));
  } else { st.gpsFailed = true; paintWhere(); manualBox.hidden = false; }

  if (me.zoneId) {
    Promise.all([
      getDocs(query(collection(db, 'facilities'), where('zoneId', '==', me.zoneId))),
      getDoc(doc(db, 'zones', me.zoneId)),
    ]).then(([fac, zone]) => {
      facilities = fac.docs.map((d) => {
        const m = d.data(), pos = m.position;
        return { id: d.id, name: m.name || 'Hospital', accepting: m.acceptingPatients !== false, geo: (pos && pos.geopoint) || m.location || null };
      }).sort((a, b) => a.name.localeCompare(b.name));
      const v = (zone.data() || {}).vehicleTypes || [];
      offered = VEHICLES.filter((t) => v.includes(t));
      paintHospitals(); paintRide();
    }).catch(() => {});
  }
  changoAllowance().then(paintPay);
}

async function send(st, facilities) {
  const me = S.me || {};
  if (!st.phoneOnly && !st.pos && !st.manual) {
    toast('Tell us where you are: type a landmark, or choose "Rider calls me".', true);
    return;
  }
  const hid = st.hospital === undefined ? (st.hospitalAuto && st.hospitalAuto.id) || null : st.hospital || null;
  const hosp = facilities.find((f) => f.id === hid);
  const ref = doc(collection(db, 'emergencyRequests'));
  const source = st.phoneOnly ? 'PHONE' : st.pos ? (st.manual ? 'MANUAL' : 'GPS (Live)') : 'MANUAL';
  const data = {
    womanUid: S.user.uid,
    location: !st.phoneOnly && st.pos ? new GeoPoint(st.pos.latitude, st.pos.longitude) : null,
    address: st.phoneOnly ? null : st.manual || null,
    voiceDescriptionUrl: null,
    status: 'PENDING',
    source,
    riderUid: null,
    riderLocation: null,
    selectedHospitalId: hosp ? hosp.id : null,
    createdAt: Timestamp.now(),
    acceptedAt: null,
    completedAt: null,
    completionCode: null,
    zoneId: me.zoneId || null,
    womanName: me.name || null,
    womanEmergencyCode: me.emergencyCode || null,
    womanPhone: me.phone || null,
    notes: null,
    selectedHospitalName: hosp ? hosp.name : null,
    ratingGiven: null,
    price: null,
    paymentStatus: null,
    paymentMethod: null,
    preferredPaymentMethod: st.pay,
    requestedVehicleType: st.ride,
    clientPlatform: 'WEB',
  };
  // On a weak signal the write waits in the queue; carry on after 8 s.
  const write = setDoc(ref, data);
  const ok = await Promise.race([write.then(() => true), new Promise((r) => setTimeout(() => r(false), 8000))]).catch((e) => {
    toast(errMsg(e, 'Your request was not sent. Please try again, or call for help.'), true);
    return null;
  });
  if (ok === null) return;
  if (!ok) toast('Weak signal: your alert will send as soon as there is network.');
  history.replaceState({ view: 'trip', arg: ref.id }, '');
  go('trip', ref.id, false);
}

// ── 2. The live trip ──────────────────────────────────────
export function tripScreen(id) {
  const body = h('div', { class: 'page' });
  show(body);
  let rider = null, riderUnsub = null, codeUnsub = null, code = null, lastStatus = null, tick = null, mapOn = false, map = null;
  const stop = () => { riderUnsub && riderUnsub(); codeUnsub && codeUnsub(); clearInterval(tick); };
  onLeave(stop);

  const unsub = onSnapshot(doc(db, 'emergencyRequests', id), (s) => {
    if (!s.exists()) return routeHome();
    const t = { id, ...s.data() };
    if (t.status === 'CANCELLED') { toast('This request was cancelled.'); return routeHome(); }
    if (t.status === 'COMPLETED') {
      if (!t.paymentStatus || t.paymentStatus === 'UNPAID') return replace('pay', id);
      if (t.ratingGiven == null && t.riderUid) return replace('rate', id);
      return routeHome();
    }
    if (t.riderUid && !riderUnsub) {
      riderUnsub = onSnapshot(doc(db, 'riders', t.riderUid), (r) => { rider = r.data() || null; paint(t); }, () => {});
    }
    if (t.dropoffCodeIssuedAt && !codeUnsub) {
      codeUnsub = onSnapshot(doc(db, 'emergencyRequests', id, 'private', 'dropoff'), (c) => { code = (c.data() || {}).code || null; paint(t); }, () => {});
    }
    if (t.status === 'ARRIVED' && lastStatus && lastStatus !== 'ARRIVED') beep();
    if (t.status === 'ACCEPTED' && lastStatus === 'PENDING') beep(1);
    lastStatus = t.status;
    paint(t);
  }, () => toast('Connection lost. Retrying…', true));
  onLeave(unsub);

  function replace(view, arg) { stop(); unsub(); history.replaceState({ view, arg }, ''); go(view, arg, false); }

  function paint(t) {
    clearInterval(tick);
    const kids = [];
    const searching = t.status === 'PENDING' || t.status === 'MANUAL_ESCALATION';
    if (searching) {
      const left = h('div', { class: 'count' });
      const start = t.createdAt && t.createdAt.toMillis ? t.createdAt.toMillis() : Date.now();
      const upd = () => {
        const secs = Math.max(0, SEARCH_SECONDS - Math.floor((Date.now() - start) / 1000));
        left.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
        if (secs === 0 && t.status === 'PENDING') { clearInterval(tick); escalate(id); }
      };
      if (t.status === 'PENDING') { upd(); tick = setInterval(upd, 1000); }
      kids.push(h('div', { class: 'radar' }, h('i', { class: 'ping' }), icon('bike', 40)),
        h('h1', { class: 'center' }, 'Finding a rider…'),
        t.status === 'PENDING'
          ? [h('p', { class: 'center muted' }, 'Ringing the riders closest to you. Help is on the way.'), left]
          : h('p', { class: 'center' }, 'No rider answered in time, so your zone manager has been told and is sending someone. Stay where you are and keep your phone on.'));
    } else {
      const title = { ACCEPTED: 'Your rider is on the way', ARRIVED: 'Your rider has arrived', IN_PROGRESS: `Heading to ${t.selectedHospitalName || 'the hospital'}` }[t.status] || t.status;
      kids.push(h('h1', {}, title));
      if (rider) {
        const loc = rider.currentLocation;
        const target = t.status === 'ACCEPTED' ? t.location : null;
        const d = target && loc ? km(loc, target) : null;
        kids.push(h('div', { class: 'card rider' },
          h('div', { class: 'row' }, h('div', {}, h('b', {}, rider.name || 'Your rider'),
            h('div', { class: 'muted small' }, [rider.vehicleColor, rider.vehicleType, rider.vehiclePlate].filter(Boolean).join(' · '),
              rider.rating ? ` · ★ ${Number(rider.rating).toFixed(1)}` : '')),
          rider.phone && h('a', { class: 'btn small', href: `tel:${rider.phone}` }, icon('phone', 18), 'Call')),
          d != null && h('div', {}, h('b', {}, `${d < 1 ? Math.round(d * 1000) + ' m' : d.toFixed(1) + ' km'} away`),
            h('span', { class: 'muted' }, ` · about ${Math.max(1, Math.round((d / 25) * 60))} min`))));
      }
      if (t.status !== 'IN_PROGRESS' && t.womanEmergencyCode) {
        kids.push(h('div', { class: 'code' }, h('small', {}, 'YOUR EMERGENCY PIN'), h('strong', {}, t.womanEmergencyCode),
          h('small', {}, 'Show it to your rider so you both know it is the right person.')));
      }
      if (t.dropoffCodeIssuedAt) {
        kids.push(h('div', { class: 'code green' }, h('small', {}, 'DROP-OFF CODE'), h('strong', {}, code || '- - - -'),
          h('small', {}, 'At the hospital, give this code to your rider to complete the trip.')));
      }
      const mapBox = h('div', { class: 'map', hidden: !mapOn });
      kids.push(h('button', { class: 'btn ghost', onclick: () => { mapOn = true; mapBox.hidden = false; showMap(mapBox, t, rider); } }, icon('map', 18), mapOn ? 'Refresh map' : 'Show map (uses data)'), mapBox);
      if (mapOn) setTimeout(() => showMap(mapBox, t, rider), 0);
    }
    if (t.shareToken) {
      kids.push(h('button', { class: 'btn ghost', onclick: () => share(t) }, icon('share', 18), 'Share with family'));
    }
    if (['PENDING', 'MANUAL_ESCALATION', 'ACCEPTED', 'ARRIVED'].includes(t.status)) {
      kids.push(h('button', { class: 'btn link', onclick: (e) => cancel(e.currentTarget, id) }, 'Cancel request'));
    }
    body.replaceChildren(...kids.flat());
  }

  async function showMap(box, t, r) {
    try {
      const L = await loadLeaflet();
      // The view repaints on every update; rebuild the map in the new box.
      if (map) map.remove();
      map = L.map(box, { zoomControl: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(map);
      const pts = [];
      const add = (g, label, color) => { if (!g) return; const ll = [g.latitude, g.longitude]; pts.push(ll); L.circleMarker(ll, { radius: 9, color, fillOpacity: 0.9 }).addTo(map).bindTooltip(label); };
      add(t.location, 'You', '#2563eb');
      add(r && r.currentLocation, 'Rider', '#059669');
      if (t.selectedHospitalId) {
        const f = (await getDoc(doc(db, 'facilities', t.selectedHospitalId))).data() || {};
        add((f.position && f.position.geopoint) || f.location, f.name || 'Hospital', '#dc2626');
      }
      if (pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 16 });
      else map.setView([5.6, -0.19], 11);
    } catch { toast('Could not load the map.', true); }
  }
}

let leaflet;
function loadLeaflet() {
  if (leaflet) return leaflet;
  leaflet = new Promise((res, rej) => {
    const css = h('link', { rel: 'stylesheet', href: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css' });
    const js = h('script', { src: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', onload: () => res(window.L), onerror: rej });
    document.head.append(css, js);
  });
  return leaflet;
}

async function escalate(id) {
  const ref = doc(db, 'emergencyRequests', id);
  try {
    await runTransaction(db, async (tx) => {
      const s = await tx.get(ref);
      if (s.data() && s.data().status === 'PENDING') tx.update(ref, { status: 'MANUAL_ESCALATION' });
    });
  } catch {}
}

async function cancel(btn, id) {
  if (!confirm('Cancel your emergency request?')) return;
  busy(btn, async () => {
    try { await updateDoc(doc(db, 'emergencyRequests', id), { status: 'CANCELLED' }); }
    catch (e) { toast(errMsg(e, 'Could not cancel. Please try again.'), true); }
  });
}

async function share(t) {
  const url = `https://us-central1-m-alert-f5e67.cloudfunctions.net/trackTrip?t=${t.shareToken}`;
  const text = `Follow my MAlert emergency ride${t.selectedHospitalName ? ' to ' + t.selectedHospitalName : ''}: ${url}`;
  try {
    if (navigator.share) await navigator.share({ title: 'MAlert trip', text, url });
    else { await navigator.clipboard.writeText(text); toast('Link copied. Paste it in a message to your family.'); }
  } catch {}
}

// ── 3. Payment ────────────────────────────────────────────
async function loadTrip(id) {
  const s = await getDoc(doc(db, 'emergencyRequests', id));
  return s.exists() ? { id, ...s.data() } : null;
}

export async function payScreen(id) {
  show(h('div', { class: 'center muted' }, 'Loading…'));
  const t = await loadTrip(id).catch(() => null);
  if (!t) return routeHome();
  if (t.paymentStatus && t.paymentStatus !== 'UNPAID') {
    return t.ratingGiven == null && t.riderUid ? go('rate', id) : routeHome();
  }
  const fare = parseFloat(t.price);
  const hasFare = !isNaN(fare);
  const chango = await changoAllowance();
  const page = h('div', { class: 'page' });
  const done = () => { history.replaceState({ view: 'rate', arg: id }, ''); go('rate', id, false); };
  const header = () => h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', {}, h('b', {}, t.selectedHospitalName || 'Your trip'), h('div', { class: 'muted small' }, 'Destination hospital')),
    h('b', { class: 'fare' }, hasFare ? money(fare) : '—')));

  const chooser = () => {
    const opts = [];
    if (changoCovers(chango, hasFare ? fare : null)) {
      opts.push(['CHANGO', 'Chango covers this ride', `Your community fund pays the rider.${chango.remaining != null ? ' ' + money(chango.remaining) + ' left for you.' : ''}`]);
    }
    opts.push(['CASH', 'Pay with cash', 'Hand the money to your rider, then tap I paid.'],
      ['SIKASAVE', 'Pay with Sikasave', 'Dial *170#, pay, and upload a screenshot.']);
    page.replaceChildren(h('h1', {}, 'Payment'), header(), h('p', { class: 'muted' }, 'How would you like to pay?'),
      ...opts.map(([m, title, sub]) => h('button', { class: 'card option', onclick: () => step(m) }, h('b', {}, title), h('span', { class: 'muted small' }, sub))));
  };

  const step = (m) => {
    const back = h('button', { class: 'btn link', onclick: chooser }, 'Change payment method');
    if (m === 'CASH') {
      const b = h('button', { class: 'btn big' }, 'I paid in cash');
      b.onclick = () => busy(b, async () => {
        try {
          await updateDoc(doc(db, 'emergencyRequests', id), { paymentMethod: 'CASH', paymentStatus: 'PAID', cashDeclaredAt: serverTimestamp(), escalateAt: deleteField() });
          done();
        } catch (e) { toast(errMsg(e), true); }
      });
      page.replaceChildren(h('h1', {}, 'Pay with cash'), header(),
        h('p', {}, `Give ${hasFare ? money(fare) : 'the fare'} to your rider, then tap below. Your trip is marked as paid straight away.`), b, back);
    } else if (m === 'SIKASAVE') {
      const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
      const up = h('button', { class: 'btn big' }, 'Upload screenshot');
      up.onclick = () => file.click();
      file.onchange = () => file.files[0] && busy(up, async () => {
        try {
          const blob = await shrink(file.files[0]);
          const url = await uploadScreenshot(`payment_screenshots/${id}_${Date.now()}.jpg`, blob, S.user.uid);
          await updateDoc(doc(db, 'emergencyRequests', id), {
            paymentMethod: 'SIKASAVE', paymentStatus: 'PAYMENT_PENDING', paymentScreenshot: url,
            paymentScreenshotUploadedAt: serverTimestamp(), escalateAt: Timestamp.fromMillis(Date.now() + 30 * 60 * 1000),
          });
          toast('Sent. Your rider will check it and confirm.');
          done();
        } catch (e) { toast(errMsg(e, 'Upload failed. Please try again.'), true); }
      });
      page.replaceChildren(h('h1', {}, 'Pay with Sikasave'), header(),
        h('ol', {}, h('li', {}, 'Dial ', h('a', { href: 'tel:*170%23' }, '*170#'), ` and pay ${hasFare ? money(fare) : 'the fare'}.`),
          h('li', {}, 'Take a screenshot of the payment message.'), h('li', {}, 'Upload it here. Your rider checks it and confirms.')),
        h('a', { class: 'btn ghost', href: 'tel:*170%23' }, icon('phone', 18), 'Dial *170#'), up, file, back);
    } else if (m === 'CHANGO') {
      const b = h('button', { class: 'btn big' }, 'Use Chango');
      b.onclick = () => busy(b, async () => {
        try { await call('chooseChango', { requestId: id }); done(); } catch (e) { toast(errMsg(e), true); }
      });
      page.replaceChildren(h('h1', {}, 'Chango pays for you'), header(),
        h('p', {}, 'You pay nothing. Your community committee pays the rider once the hospital confirms you arrived.'), b, back);
    }
  };
  chooser();
  show(page);
}

// Phone photos are several MB; a 1280 px JPEG is plenty to read a receipt.
async function shrink(file) {
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7));
  } catch { return file; }
}

// ── 4. Rating ─────────────────────────────────────────────
export async function rateScreen(id) {
  const t = await loadTrip(id).catch(() => null);
  if (!t || !t.riderUid || t.ratingGiven != null) return routeHome();
  const rider = (await getDoc(doc(db, 'riders', t.riderUid)).catch(() => null))?.data() || {};
  let stars = 0;
  const row = h('div', { class: 'stars' });
  const paint = () => row.replaceChildren(...[1, 2, 3, 4, 5].map((n) =>
    h('button', { class: n <= stars ? 'on' : '', 'aria-label': `${n} stars`, onclick: () => { stars = n; paint(); } }, icon('star', 40))));
  paint();
  const submit = h('button', { class: 'btn big' }, 'Submit Rating & Finish');
  submit.onclick = () => {
    if (!stars) return toast('Please select a rating', true);
    busy(submit, async () => {
      try {
        const riderRef = doc(db, 'riders', t.riderUid), reqRef = doc(db, 'emergencyRequests', id);
        await runTransaction(db, async (tx) => {
          const r = await tx.get(riderRef);
          if (!r.exists()) return;
          const d = r.data();
          const cur = Number(d.rating ?? 5), count = Number(d.ratingCount ?? d.totalTrips ?? 0), n = count + 1;
          tx.update(riderRef, { rating: Number(((cur * count + stars) / n).toFixed(1)), ratingCount: n });
          tx.update(reqRef, { ratingGiven: stars });
        });
        toast('Thanks for your feedback!');
        routeHome();
      } catch (e) { toast(errMsg(e, 'Failed to submit rating'), true); }
    });
  };
  show(h('div', { class: 'page center' },
    h('h1', {}, `Rate ${rider.name || 'your rider'}`),
    h('p', { class: 'muted' }, 'How was your ride?'), row, submit,
    h('button', { class: 'btn link', onclick: routeHome }, 'Not now')));
}
