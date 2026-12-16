// MAlert on the web, for pregnant women: the same account and data as the app.
import { onAuthStateChanged, signInWithCustomToken, signOut } from 'firebase/auth';
import {
  doc, getDoc, getDocs, setDoc, updateDoc, collection, query, where, orderBy, limit, onSnapshot,
} from 'firebase/firestore';
import { auth, db, call } from './firebase.js';
import { h, show, onLeave, toast, errMsg, busy, ghPhone, money, toDate, dayLabel, icon } from './ui.js';
import { requestScreen, tripScreen, payScreen, rateScreen } from './trip.js';

export const S = { user: null, me: null, trips: [], tripsReady: false, listeners: new Set() };
const ACTIVE = ['PENDING', 'ACCEPTED', 'ARRIVED', 'IN_PROGRESS', 'MANUAL_ESCALATION'];
const LANGS = [['en', 'English'], ['tw', 'Twi'], ['ee', 'Ewe'], ['gaa', 'Ga'], ['dag', 'Dagbani']];

// ── Navigation (the phone's back button works) ─────────────
const views = {};
export function go(view, arg, push = true) {
  if (push) history.pushState({ view, arg }, '');
  (views[view] || views.home)(arg);
}
addEventListener('popstate', (e) => {
  if (!S.user) return;
  const st = e.state || { view: 'home' };
  // Never go "back" into a finished step of a trip.
  if (['trip', 'pay', 'rate', 'request'].includes(st.view)) return routeHome();
  go(st.view, st.arg, false);
});

// ── Boot ─────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  S.user = user;
  S.unsubTrips && S.unsubTrips();
  if (!user) { S.me = null; return phoneScreen(); }
  // Ask the browser not to clear her sign-in when the phone runs low on space.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  show(h('div', { class: 'center muted' }, 'Loading…'));
  try {
    const [u, w] = await Promise.all([getDoc(doc(db, 'users', user.uid)), getDoc(doc(db, 'pregnantWomen', user.uid))]);
    if (u.exists() && u.data().role !== 'PREGNANT_WOMAN') return notWoman();
    if (!w.exists()) return setupScreen();
    S.me = w.data();
    watchTrips();
  } catch (e) {
    show(h('div', { class: 'center' }, h('p', {}, 'No connection. Check your data and try again.'),
      h('button', { class: 'btn', onclick: () => location.reload() }, 'Try again')));
  }
});

// One listener feeds the home banner, the active trip and History.
function watchTrips() {
  let first = true;
  S.unsubTrips = onSnapshot(
    query(collection(db, 'emergencyRequests'), where('womanUid', '==', S.user.uid), orderBy('createdAt', 'desc'), limit(30)),
    (snap) => {
      S.trips = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      S.tripsReady = true;
      S.listeners.forEach((f) => f());
      if (first) { first = false; routeHome(); }
    },
    () => { if (first) { first = false; routeHome(); } },
  );
}

export const activeTrip = () => S.trips.find((t) => ACTIVE.includes(t.status));
const needsPayment = (t) => t.status === 'COMPLETED' && (!t.paymentStatus || t.paymentStatus === 'UNPAID');

// Straight into a live trip if there is one, else home.
export function routeHome() {
  const t = activeTrip();
  history.replaceState({ view: t ? 'trip' : 'home', arg: t && t.id }, '');
  t ? go('trip', t.id, false) : go('home', null, false);
}

function notWoman() {
  show(h('div', { class: 'page center' },
    h('h1', {}, 'This page is for pregnant women'),
    h('p', { class: 'muted' }, 'Riders, facilities, committees and zone managers use the MAlert app.'),
    h('a', { class: 'btn', href: '/#download' }, 'Get the app'),
    h('button', { class: 'btn ghost', onclick: () => signOut(auth) }, 'Sign out')));
}

// ── Sign in: phone number, then PIN ────────────────────────
function brand() {
  return h('div', { class: 'brand' }, h('img', { src: '/app/icon-96.png', alt: '', width: 56, height: 56 }),
    h('div', {}, h('b', {}, 'MAlert'), h('small', {}, 'Emergency rides for pregnant women')));
}

function phoneScreen() {
  const input = h('input', { type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '024 412 3456', required: true });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Continue');
  show(h('form', {
    class: 'page', onsubmit: (e) => {
      e.preventDefault();
      busy(btn, async () => {
        try {
          const r = await call('authLookup', { phone: input.value });
          if (r.exists && !r.hasPin) return toast('This number was set up before PINs. Ask your facility or zone manager to reset your PIN.', true);
          pinScreen(input.value, r.exists);
        } catch (err) { toast(errMsg(err), true); }
      });
    },
  }, brand(),
  h('h1', {}, 'Your phone number'),
  h('p', { class: 'muted' }, 'Use the number on your phone. No SMS code is needed.'),
  h('label', {}, 'Phone number', input), btn,
  h('p', { class: 'small muted' }, 'Can install apps? ', h('a', { href: '/#download' }, 'Get the MAlert app'), ' for alerts even when your phone is locked.')));
  input.focus();
}

function pinInput(label) {
  return h('label', {}, label, h('input', {
    class: 'pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]{4}', maxlength: 4, autocomplete: 'off', required: true,
  }));
}

function pinScreen(phone, exists) {
  const a = pinInput(exists ? 'Your 4-number PIN' : 'Choose a 4-number PIN');
  const b = exists ? null : pinInput('Type it again');
  const btn = h('button', { class: 'btn', type: 'submit' }, exists ? 'Sign in' : 'Create account');
  show(h('form', {
    class: 'page', onsubmit: (e) => {
      e.preventDefault();
      const pin = a.querySelector('input').value;
      if (b && b.querySelector('input').value !== pin) return toast('The two PINs are not the same.', true);
      busy(btn, async () => {
        try {
          const r = await call(exists ? 'authSignIn' : 'authSignUp', { phone, pin });
          await signInWithCustomToken(auth, r.token);
        } catch (err) { toast(errMsg(err), true); }
      });
    },
  }, h('button', { type: 'button', class: 'back', onclick: phoneScreen }, icon('back'), 'Back'),
  h('h1', {}, exists ? 'Welcome back' : 'Create your PIN'),
  h('p', { class: 'muted' }, exists ? `Enter the PIN for ${ghPhone(phone)}.` : 'You will use this PIN to sign in. Do not share it.'),
  a, b, btn,
  exists && h('p', { class: 'small muted' }, 'Forgot your PIN? Ask your facility or zone manager to reset it.')));
  a.querySelector('input').focus();
}

// ── Profile setup (new account), same fields as the app ───────
async function setupScreen() {
  const zones = (await getDocs(collection(db, 'zones'))).docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((x, y) => String(x.name).localeCompare(String(y.name)));
  const f = (name, label, attrs = {}) => h('label', {}, label, h('input', { name, ...attrs }));
  const form = h('form', { class: 'page' },
    h('h1', {}, 'Welcome to MAlert'),
    h('p', { class: 'muted' }, 'A few details so help reaches you fast in an emergency.'),
    f('name', 'Full name', { required: true, autocomplete: 'name' }),
    h('label', {}, 'Your zone', h('select', { name: 'zone', required: true },
      zones.map((z) => h('option', { value: z.id }, z.name || z.id)))),
    f('due', 'Due date (if you know it)', { type: 'date', min: new Date().toISOString().slice(0, 10) }),
    h('h2', {}, 'Emergency relative'),
    f('kin', 'Their name', { required: true }),
    f('kinPhone', 'Their phone number', { type: 'tel', inputmode: 'tel', required: true }),
    h('label', {}, 'How you usually pay', h('select', { name: 'pay' },
      h('option', { value: 'CASH' }, 'Cash'), h('option', { value: 'SIKASAVE' }, 'Sikasave'))),
    h('label', {}, 'Your language', h('select', { name: 'lang' }, LANGS.map(([v, n]) => h('option', { value: v }, n)))),
    h('button', { class: 'btn', type: 'submit' }, 'Complete setup'),
    h('button', { class: 'btn ghost', type: 'button', onclick: () => signOut(auth) }, 'Sign out'));
  form.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    busy(form.querySelector('[type=submit]'), async () => {
      try {
        const uid = S.user.uid, now = new Date().toISOString();
        const phone = ghPhone(S.user.phoneNumber);
        const userRef = doc(db, 'users', uid);
        const u = await getDoc(userRef);
        if (!u.exists()) {
          await setDoc(userRef, { uid, role: 'PREGNANT_WOMAN', name: v.name.trim(), phone, profilePicUrl: null, createdAt: now, zoneId: v.zone, status: null });
        } else {
          await setDoc(userRef, { name: v.name.trim(), phone }, { merge: true });
        }
        const w = {
          name: v.name.trim(), phone, email: null,
          emergencyCode: String(Math.floor(Math.random() * 10000)).padStart(4, '0'),
          dueDate: v.due ? new Date(v.due).toISOString() : null, bloodGroup: null,
          nextOfKinName: v.kin.trim(), nextOfKinPhone: ghPhone(v.kinPhone),
          zoneId: v.zone, preferredPaymentMethod: v.pay, language: v.lang, createdAt: now,
        };
        await setDoc(doc(db, 'pregnantWomen', uid), w);
        S.me = w;
        toast(`Done! Your emergency code is ${w.emergencyCode}. Share it with your family.`);
        watchTrips();
      } catch (err) { toast(errMsg(err, 'Could not save. Please try again.'), true); }
    });
  };
  show(form);
}

// ── Home / History / Profile ───────────────────────────────
function tabs(active) {
  const t = (view, ic, label) => h('button', { class: view === active ? 'on' : '', onclick: () => view !== active && go(view) }, icon(ic), label);
  return h('nav', { class: 'tabs' }, t('home', 'home', 'Home'), t('history', 'history', 'History'), t('profile', 'person', 'Profile'));
}

function live(render) {
  S.listeners.add(render);
  onLeave(() => S.listeners.delete(render));
}

views.home = () => {
  const me = S.me || {};
  const banner = h('div');
  const paint = () => {
    const unpaid = S.trips.filter(needsPayment);
    banner.replaceChildren(...(unpaid.length ? [h('button', { class: 'banner', onclick: () => go('pay', unpaid[0].id) },
      h('b', {}, 'Awaiting payment'), h('span', {}, `Tap to pay for your trip to ${unpaid[0].selectedHospitalName || 'the hospital'}`))] : []));
  };
  paint();
  live(paint);

  const care = h('div');
  const unsub = onSnapshot(doc(db, 'pregnantWomen', S.user.uid), (s) => {
    if (!s.exists()) return;
    S.me = s.data();
    care.replaceChildren(careCard(S.me), tipsBlock(S.me));
  });
  onLeave(unsub);

  show(h('div', { class: 'page has-tabs' },
    h('header', { class: 'hello' }, h('div', {}, h('h1', {}, `Hello, ${(me.name || '').split(' ')[0] || 'there'}`), h('small', {}, 'Emergency Service'))),
    banner,
    h('button', { class: 'sos', onclick: () => go('request') }, h('span', {}, 'SOS')),
    h('p', { class: 'center muted' }, 'Tap in case of emergency'),
    care),
  tabs('home'));
};

function weeksLeft(due) {
  const d = toDate(due);
  if (!d) return null;
  return Math.round((d - Date.now()) / (7 * 864e5));
}

function careCard(w) {
  const wk = weeksLeft(w.dueDate);
  const due = wk == null ? null : wk > 0 ? `Due in ${wk} week${wk === 1 ? '' : 's'}` : wk === 0 ? 'Due this week' : 'Past due date';
  if (!w.careFacilityId) {
    return due ? h('div', { class: 'card' }, icon('calendar'), ' ', h('b', {}, due)) : h('div');
  }
  const appt = toDate(w.nextAppointmentAt);
  return h('div', { class: 'card' },
    h('div', { class: 'row' }, h('b', {}, w.careFacilityName || 'Your facility'), due && h('span', { class: 'pill' }, due)),
    w.nurseName && h('div', { class: 'muted' }, `Your nurse: ${w.nurseName}`),
    appt && h('div', {}, h('b', {}, `Next visit · ${dayLabel(appt)}`)));
}

// Health tips: titles only; the audio downloads only when she taps play.
function tipsBlock(w) {
  if (!w.careFacilityId) return h('div');
  const box = h('div', { class: 'card' }, h('b', {}, 'Health tips'), h('div', { class: 'muted small' }, `From ${w.careFacilityName || 'your facility'}`));
  getDocs(query(collection(db, 'facilities', w.careFacilityId, 'tips'),
    where('audience', 'in', ['ALL', S.user.uid]), orderBy('createdAt', 'desc'), limit(5)))
    .then((snap) => {
      if (snap.empty) return box.append(h('div', { class: 'muted small' }, 'No tips yet.'));
      let audio;
      snap.docs.forEach((d) => {
        const t = d.data();
        const btn = h('button', { class: 'play', 'aria-label': 'Play' }, icon('play'));
        btn.onclick = () => {
          if (audio && audio.src === t.audioUrl && !audio.paused) { audio.pause(); return; }
          if (audio) audio.pause();
          box.querySelectorAll('.play').forEach((b) => b.replaceChildren(icon('play')));
          audio = new Audio(t.audioUrl);
          audio.play().catch(() => toast('Could not play this tip.', true));
          btn.replaceChildren(icon('pause'));
          audio.onpause = audio.onended = () => btn.replaceChildren(icon('play'));
        };
        box.append(h('div', { class: 'tip' }, btn,
          h('div', {}, h('b', {}, t.title || 'Health tip'), h('div', { class: 'muted small' },
            [t.authorName, t.durationSec ? `${Math.max(1, Math.round(t.durationSec / 60))} min` : null].filter(Boolean).join(' · ')))));
      });
      onLeave(() => audio && audio.pause());
    })
    .catch(() => {});
  return box;
}

const PAY_LABEL = { CASH: 'Cash', SIKASAVE: 'Sikasave', CHANGO: 'Chango', CARD: 'Card', MOMO: 'Mobile money' };
function payPill(t) {
  const m = PAY_LABEL[t.paymentMethod] || '';
  switch (t.paymentStatus) {
    case 'PAID': return h('span', { class: 'pill ok' }, `Paid${m ? ' · ' + m : ''}`);
    case 'COMMITTEE_PENDING': return h('span', { class: 'pill' }, 'Chango');
    case 'PAYMENT_PENDING': case 'PAYMENT_PROCESSING': return h('span', { class: 'pill' }, 'Processing');
    case 'ESCALATED': return h('span', { class: 'pill' }, 'With committee');
    default: return t.status === 'COMPLETED' ? h('span', { class: 'pill warn' }, 'Awaiting payment') : null;
  }
}
const STATUS = { PENDING: 'Finding a rider', ACCEPTED: 'Rider on the way', ARRIVED: 'Rider arrived', IN_PROGRESS: 'Heading to hospital', COMPLETED: 'Completed', CANCELLED: 'Cancelled', MANUAL_ESCALATION: 'Finding a rider' };

views.history = () => {
  const list = h('div');
  const paint = () => {
    if (!S.trips.length) return list.replaceChildren(h('p', { class: 'muted center' }, 'No trips yet.'));
    list.replaceChildren(...S.trips.map((t) => {
      const d = toDate(t.createdAt);
      const open = needsPayment(t) ? () => go('pay', t.id) : ACTIVE.includes(t.status) ? () => go('trip', t.id) : null;
      return h(open ? 'button' : 'div', { class: 'card trip', onclick: open },
        h('div', { class: 'row' }, h('b', {}, t.selectedHospitalName || 'Emergency ride'), payPill(t)),
        h('div', { class: 'muted small' }, `${dayLabel(d)} · ${STATUS[t.status] || t.status}${t.price ? ' · ' + money(t.price) : ''}`));
    }));
  };
  paint();
  live(paint);
  show(h('div', { class: 'page has-tabs' }, h('h1', {}, 'Your trips'), list), tabs('history'));
};

views.profile = () => {
  const me = S.me || {};
  const row = (k, v) => h('div', { class: 'kv' }, h('span', {}, k), h('b', {}, v || '—'));
  const lang = (LANGS.find(([c]) => c === me.language) || [])[1];
  let installBtn = null;
  if (window.__installPrompt) {
    installBtn = h('button', { class: 'btn ghost', onclick: async () => { window.__installPrompt.prompt(); window.__installPrompt = null; } }, 'Add MAlert to your home screen');
  }
  show(h('div', { class: 'page has-tabs' },
    h('h1', {}, me.name || 'Your profile'),
    h('div', { class: 'card' },
      row('Phone', me.phone), row('Emergency code', me.emergencyCode),
      row('Due date', dayLabel(toDate(me.dueDate))), row('Preferred payment', PAY_LABEL[me.preferredPaymentMethod]),
      row('Language', lang), row('Emergency relative', me.nextOfKinName), row('Relative number', me.nextOfKinPhone)),
    h('button', { class: 'btn', onclick: () => go('edit') }, 'Edit profile'),
    installBtn,
    h('a', { class: 'btn ghost', href: '/#download' }, 'Get the Android app'),
    h('button', { class: 'btn ghost', onclick: () => { S.unsubTrips && S.unsubTrips(); signOut(auth); } }, 'Sign out')),
  tabs('profile'));
};

views.edit = () => {
  const me = S.me || {};
  const due = toDate(me.dueDate);
  const form = h('form', { class: 'page' },
    h('button', { type: 'button', class: 'back', onclick: () => history.back() }, icon('back'), 'Back'),
    h('h1', {}, 'Edit profile'),
    h('label', {}, 'Full name', h('input', { name: 'name', value: me.name || '', required: true })),
    h('label', {}, 'Due date', h('input', { name: 'due', type: 'date', value: due ? due.toISOString().slice(0, 10) : '' })),
    h('label', {}, 'Emergency relative', h('input', { name: 'kin', value: me.nextOfKinName || '' })),
    h('label', {}, 'Relative number', h('input', { name: 'kinPhone', type: 'tel', value: me.nextOfKinPhone || '' })),
    h('label', {}, 'How you usually pay', h('select', { name: 'pay' },
      ['CASH', 'SIKASAVE'].map((m) => h('option', { value: m, selected: me.preferredPaymentMethod === m }, PAY_LABEL[m])))),
    h('label', {}, 'Your language', h('select', { name: 'lang' }, LANGS.map(([v, n]) => h('option', { value: v, selected: me.language === v }, n)))),
    h('button', { class: 'btn', type: 'submit' }, 'Save'));
  form.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    busy(form.querySelector('[type=submit]'), async () => {
      try {
        const patch = {
          name: v.name.trim(), dueDate: v.due ? new Date(v.due).toISOString() : null,
          nextOfKinName: v.kin.trim(), nextOfKinPhone: ghPhone(v.kinPhone),
          preferredPaymentMethod: v.pay, language: v.lang,
        };
        await updateDoc(doc(db, 'pregnantWomen', S.user.uid), patch);
        if (patch.name !== me.name) await updateDoc(doc(db, 'users', S.user.uid), { name: patch.name }).catch(() => {});
        S.me = { ...me, ...patch };
        toast('Saved');
        history.back();
      } catch (err) { toast(errMsg(err, 'Could not save.'), true); }
    });
  };
  show(form);
};

views.request = () => requestScreen();
views.trip = (id) => tripScreen(id);
views.pay = (id) => payScreen(id);
views.rate = (id) => rateScreen(id);

// "Add to home screen" when the browser offers it.
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__installPrompt = e; });
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {}));
