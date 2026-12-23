// Plain (server- and client-safe) translation helpers. Components use useT() from './index'; library code that formats
// text (shipping notes, price chips, processing times) takes a Locale and calls these directly.
import { Fragment, createElement, type ReactNode } from 'react'
import { intlLocale, type Locale } from './config'
import { en, type MessageKey } from './en'
import { ar } from './ar'

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { en, ar }

type Vars = Record<string, string | number>
/** Keys that have plural forms (`unit.items.one`, `.two`, `.few`, `.many`, `.other`) by their base (`unit.items`). */
export type PluralKey = MessageKey extends infer K ? (K extends `${infer B}.other` ? B : never) : never

export function translate(locale: Locale, key: MessageKey, vars?: Vars): string {
  const text = DICTIONARIES[locale][key] ?? en[key] ?? key
  return vars ? text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : text
}

const rules = new Map<Locale, Intl.PluralRules>()
/**
 * The plural form for `count` (Arabic has six: zero, one, two, few, many, other); a form a language doesn't list falls
 * back to `.other`. `{count}` in the text is the number.
 */
export function plural(locale: Locale, base: PluralKey, count: number, vars?: Vars): string {
  let r = rules.get(locale)
  if (!r) rules.set(locale, (r = new Intl.PluralRules(intlLocale(locale))))
  const dict = DICTIONARIES[locale] as Record<string, string>
  const form = `${base}.${r.select(count)}`
  const key = (form in dict ? form : `${base}.other`) as MessageKey
  return translate(locale, key, { count, ...vars })
}

/** Like translate, but `{name}` may be a React node (a <bdi> around a maker's name, a link). */
export function translateRich(locale: Locale, key: MessageKey, vars: Record<string, ReactNode>): ReactNode {
  const text = DICTIONARIES[locale][key] ?? en[key] ?? key
  return text.split(/\{(\w+)\}/).map((part, i) => createElement(Fragment, { key: i }, i % 2 ? (part in vars ? vars[part] : `{${part}}`) : part))
}
