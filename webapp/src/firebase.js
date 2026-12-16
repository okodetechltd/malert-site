// Firebase for the web app: only the pieces it uses, so the bundle stays small.
// The config is the public web-app config (not a secret); access is enforced
// by the Firestore and Storage rules and the callable functions.
import { initializeApp } from 'firebase/app';
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, connectAuthEmulator, signInWithCustomToken } from 'firebase/auth';
import { initializeFirestore, memoryLocalCache, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';

export const app = initializeApp({
  apiKey: 'AIzaSyAL50UcOqtbAHQv3R84llbOJPMu1Uxr8ug',
  authDomain: 'm-alert-f5e67.firebaseapp.com',
  projectId: 'm-alert-f5e67',
  storageBucket: 'm-alert-f5e67.firebasestorage.app',
  messagingSenderId: '143459103539',
  appId: '1:143459103539:web:617c72d5e75146f63f0446',
});

// No popup/redirect resolver: sign-in is by custom token only.
export const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });

// Long polling is auto-detected for networks that block streaming.
export const db = initializeFirestore(app, { localCache: memoryLocalCache(), experimentalAutoDetectLongPolling: true });

// Dev build only (node build.mjs --dev): local emulators and a test sign-in.
// esbuild drops this block from the real build.
if (__EMU__) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8098);
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  window.__emuSignIn = (uid) => signInWithCustomToken(auth, `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ uid, iat: 0, exp: 9999999999, aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', iss: 'x', sub: 'x' })}.`);
}

const fns = getFunctions(app, 'us-central1');
export const call = async (name, data) => (await httpsCallable(fns, name)(data)).data;

// Storage only for the Sikasave screenshot and the voice note: loaded when needed.
export async function uploadFile(path, blob, contentType, customMetadata) {
  const { getStorage, ref, uploadBytes, getDownloadURL, connectStorageEmulator } = await import('firebase/storage');
  const storage = getStorage(app);
  if (__EMU__ && !storage._emu) { connectStorageEmulator(storage, '127.0.0.1', 9199); storage._emu = true; }
  const r = ref(storage, path);
  await uploadBytes(r, blob, { contentType, customMetadata });
  return getDownloadURL(r);
}
