import { initializeApp } from "firebase/app";
import { doc, getFirestore, onSnapshot } from "firebase/firestore";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
const env = import.meta.env;
const app = initializeApp({
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
});
const auth = getAuth(app);
export const watch = (topic: string, cb: () => void, onError: () => void) =>
  onSnapshot(doc(getFirestore(app), "signals", topic), cb, onError);
export const observe = (cb: (signed: boolean) => void) =>
  onAuthStateChanged(auth, (u) => cb(!!u));
export const token = () => auth.currentUser?.getIdToken();
export const login = (email: string, password: string) =>
  signInWithEmailAndPassword(auth, email, password);
export const logout = () => signOut(auth);
