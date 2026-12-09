'use client'
import { getApps, initializeApp } from 'firebase/app'
import { getAuth, signOut } from 'firebase/auth'
import { auth as rideAuth } from './firebase'

// Public Firebase web configuration from SENDIT. The default app name and API
// key must match SENDIT for same-origin Firebase Auth persistence.
const firebaseConfig = {
  apiKey: "AIzaSyD7K7snV0HJfnW7PDZdlRjBc70Wq5uvPv0",
  authDomain: "sendit-16cbe.firebaseapp.com",
  databaseURL: "https://sendit-16cbe-default-rtdb.firebaseio.com",
  projectId: "sendit-16cbe",
  storageBucket: "sendit-16cbe.appspot.com",
  messagingSenderId: "594550385469",
  appId: "1:594550385469:web:0d287f28af74249c8ef354"
}
const senditApp = getApps().find(a=>a.name==='[DEFAULT]') || initializeApp(firebaseConfig)
export const senditAuth = getAuth(senditApp)

export function clearRideSessionHints(){
  try {
    for(let i=localStorage.length-1;i>=0;i--){
      const key=localStorage.key(i)
      if(key?.startsWith('nexride-')) localStorage.removeItem(key)
    }
  } catch {}
}

export async function logoutZone(){
  // Sign out of the source first so the gate cannot immediately re-authenticate.
  await signOut(senditAuth)
  await signOut(rideAuth)
  clearRideSessionHints()
  window.location.replace('/login')
}
