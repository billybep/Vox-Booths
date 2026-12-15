'use client'
import { useState, type FormEvent } from 'react'
import { isEmail } from '../lib/format'
import { pillPrimary } from './ui'
import { WordReveal } from '../motion/WordReveal'

/** Light line-art sprig for the card corners. Decorative only. */
function Sprig({ className }: { className: string }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 120 120" fill="none" stroke="#D9CBB5" strokeWidth="1.2" strokeLinecap="round" className={'pointer-events-none absolute ' + className}>
    <path d="M10 112C34 86 58 58 104 10" />
    <path d="M30 90c-12-2-20 2-24 10 10 3 19 0 24-10zM30 90c2-12-2-20-10-25-3 10 0 19 10 25z" />
    <path d="M52 66c-12-2-20 2-24 10 10 3 19 0 24-10zM52 66c2-12-2-20-10-25-3 10 0 19 10 25z" />
    <path d="M74 42c-12-2-20 2-24 10 10 3 19 0 24-10zM74 42c2-12-2-20-10-25-3 10 0 19 10 25z" />
    <path d="M94 20c-10-1-16 3-19 10 8 2 15-1 19-10z" />
  </svg>
}

/** There is no newsletter API yet: the form validates and confirms, and sends nothing. */
export function NewsletterBand() {
  const [email, setEmail] = useState('')
  const [msg, setMsg] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setMsg(isEmail(email.trim()) ? 'Bazaar Day emails open soon. Nothing was saved yet, so please check back.' : 'Enter a valid email address.')
  }
  return <section aria-labelledby="newsletter-title" className="mx-auto mt-8 max-w-[1240px] px-4 md:mt-10 md:px-6">
    <div className="relative isolate flex flex-col overflow-hidden rounded-[14px] border border-line-warm bg-cream-card p-5 md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-6 md:rounded-2xl md:px-12 md:py-9">
      <Sprig className="-bottom-5 -left-5 -z-10 size-16 md:size-20" />
      <Sprig className="-right-5 -top-5 -z-10 size-16 rotate-180 md:size-20" />
      <div className="md:flex-[1_1_360px]">
        <h2 id="newsletter-title" className="m-0 font-display text-[22px] font-normal text-navy md:text-[30px]"><WordReveal text="Never miss a Bazaar Day" /></h2>
        <p className="m-0 mt-1.5 text-[14px] text-ink-warm md:text-[16px]">One email before each market day. Unsubscribe anytime.</p>
      </div>
      <form onSubmit={submit} noValidate className="mt-3 flex flex-col gap-2 md:mt-0 md:flex-[1_1_400px] md:flex-row">
        <label htmlFor="newsletter-email" className="vb-sr-only">Email address</label>
        <input id="newsletter-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Your email"
          className="min-h-12 min-w-0 flex-1 rounded-full border border-[light-dark(#DDD6CC,#34302A)] bg-surface px-5 text-[16px] text-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vb-blue md:text-[15px]" />
        <button type="submit" className={'btn-reset min-h-12 md:px-7 ' + pillPrimary}>Remind me</button>
      </form>
      <p role="status" className="m-0 w-full text-[14px] text-ink-2 empty:hidden max-md:mt-2">{msg}</p>
    </div>
  </section>
}
