// Signing in with a vehnicate account: the same Firebase project the vehnicate dashboard
// (dashboard.vehnicate.com) signs its users into, with the same methods (Google, or e-mail and
// password). Anyone with a vehnicate account gets the garage: a choice of vehicles to drive (the
// 3D models in assets/vehicles) and a look for when they walk.
//
// The Firebase SDK is only fetched when someone opens the sign-in panel, so the game (and the rest
// of the site) doesn't carry it otherwise. The web config is public by design (it is in the
// dashboard's own page); VITE_FIREBASE_* variables override it.

const CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyDqznkvH2y93BYc3chD-ExV3MMFqkzvnc0',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'vehnicatelogin.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'vehnicatelogin',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'vehnicatelogin.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '1088463950262',
  ...(import.meta.env.VITE_FIREBASE_APP_ID ? { appId: import.meta.env.VITE_FIREBASE_APP_ID } : {}),
}

let ready = null
function firebase() {
  if (!ready) {
    ready = Promise.all([import('firebase/app'), import('firebase/auth')]).then(([app, auth]) => {
      const instance = app.getApps().length ? app.getApp() : app.initializeApp(CONFIG)
      const a = auth.getAuth(instance)
      return { auth: a, mod: auth }
    })
  }
  return ready
}

// the signed-in user as the game needs it (no more than a name and an id)
const userOf = (u) => (u ? { uid: u.uid, name: u.displayName || (u.email ? u.email.split('@')[0] : 'vehnicate driver') } : null)

// Calls back with the user (or null) now and whenever it changes. Returns an unsubscribe.
// If the visitor has signed in before, Firebase restores the session on its own.
export function watchAccount(callback) {
  let stop = null
  let cancelled = false
  // only load Firebase on page load if a session is likely (signed in before in this browser)
  const remembered = (() => { try { return window.localStorage.getItem('vehnicate.drive.account') === '1' } catch { return false } })()
  if (remembered) {
    firebase().then(({ auth, mod }) => {
      if (cancelled) return
      stop = mod.onAuthStateChanged(auth, (u) => callback(userOf(u)))
    }).catch(() => callback(null))
  } else callback(null)
  return () => { cancelled = true; stop?.() }
}

const remember = (on) => { try { window.localStorage.setItem('vehnicate.drive.account', on ? '1' : '0') } catch { /* private mode */ } }

const MESSAGES = {
  'auth/invalid-credential': 'That e-mail and password don\'t match a vehnicate account.',
  'auth/wrong-password': 'That e-mail and password don\'t match a vehnicate account.',
  'auth/user-not-found': 'There\'s no vehnicate account with that e-mail.',
  'auth/invalid-email': 'That doesn\'t look like an e-mail address.',
  'auth/too-many-requests': 'Too many attempts. Wait a minute and try again.',
  'auth/popup-closed-by-user': 'The Google window was closed before signing in.',
  'auth/popup-blocked': 'The browser blocked the Google window. Allow pop-ups for this site and try again.',
  'auth/unauthorized-domain': 'Signing in isn\'t enabled for this website yet.',
  'auth/network-request-failed': 'Couldn\'t reach the sign-in service. Check your connection.',
}
const explain = (error) => MESSAGES[error?.code] || 'Couldn\'t sign in. Please try again.'

export async function signInWithGoogle() {
  const { auth, mod } = await firebase()
  try {
    const result = await mod.signInWithPopup(auth, new mod.GoogleAuthProvider())
    remember(true)
    return userOf(result.user)
  } catch (error) {
    throw new Error(explain(error))
  }
}

export async function signInWithEmail(email, password) {
  const { auth, mod } = await firebase()
  try {
    const result = await mod.signInWithEmailAndPassword(auth, email.trim(), password)
    remember(true)
    return userOf(result.user)
  } catch (error) {
    throw new Error(explain(error))
  }
}

// after a sign-in made here, keep following the session (sign-out in another tab, expiry)
export async function followAccount(callback) {
  const { auth, mod } = await firebase()
  return mod.onAuthStateChanged(auth, (u) => callback(userOf(u)))
}

export async function signOutAccount() {
  remember(false)
  const { auth, mod } = await firebase()
  await mod.signOut(auth)
}
