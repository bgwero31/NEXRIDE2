'use client'
import { useEffect, useState } from 'react'
import { onAuthStateChanged, setPersistence, inMemoryPersistence, signInWithCustomToken, signOut } from 'firebase/auth'
import { auth } from '../../lib/firebase'
import { senditAuth, clearRideSessionHints } from '../../lib/senditSession'

let queue = Promise.resolve()
export default function SenditSessionGate({children}){
  const [status,setStatus]=useState('Connecting your SENDIT account…')
  const [ready,setReady]=useState(false)
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    let active=true, revision=0
    let controller
    const stop=onAuthStateChanged(senditAuth,user=>{
      const version=++revision
      controller?.abort()
      setReady(false);setFailed(false)
      setStatus(user?'Connecting your SENDIT account…':'Sign in to SENDIT to continue.')
      const current=()=>active&&version===revision
      queue=queue.catch(()=>{}).then(async()=>{
        if(!current())return
        try {
          await signOut(auth)
          await setPersistence(auth,inMemoryPersistence)
          // Clear legacy session identifiers so a different account cannot
          // resume a previous customer's saved request or trip.
          clearRideSessionHints()
          if(!user || !current())return
          controller=new AbortController()
          const token=await user.getIdToken()
          if(!current())return
          const response=await fetch('/api/nexride/sso',{
            method:'POST',headers:{Authorization:'Bearer '+token},
            cache:'no-store',signal:controller.signal
          })
          const result=await response.json()
          if(!current())return
          if(!response.ok || typeof result.customToken!=='string' || typeof result.rideUid!=='string')throw Error(result.error||'Shared login unavailable.')
          const credential=await signInWithCustomToken(auth,result.customToken)
          if(!current()||senditAuth.currentUser?.uid!==user.uid||credential.user.uid!==result.rideUid){
            await signOut(auth)
            return
          }
          setReady(true)
        } catch(error) {
          await signOut(auth).catch(()=>{})
          if(current()){
            setFailed(true)
            setStatus(error?.name==='SyntaxError'?'Shared login is not available on this address. Open NEXRIDE from SENDIT.':error?.message||'Could not connect your account.')
          }
        }
      })
    },()=>{
      setReady(false);setFailed(true);setStatus('Could not read your SENDIT session.')
    })
    return ()=>{active=false;revision++;controller?.abort();stop()}
  },[])
  if(ready)return children
  return <main className="nx-login-container">
    <section className="nx-login-sheet mounted">
      <div className="nx-login-brand-mini"><img src="/rides/nexride-mark.webp" alt="" className="nx-mini-logo"/><h1 className="nx-mini-title">NEXRIDE</h1></div>
      <h2 className="nx-auth-sheet-title">Continue with SENDIT</h2>
      <p className="nx-auth-sheet-subtitle" role="status">{status}</p>
      {failed&&<button type="button" className="nx-btn nx-btn-primary nx-btn-block" onClick={()=>window.location.reload()}>Retry connection</button>}
      <a href="/" className="nx-btn nx-btn-secondary nx-btn-block">Back to SENDIT</a>
    </section>
  </main>
}
