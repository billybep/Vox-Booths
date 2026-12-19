'use client'
import { Search } from 'lucide-react'
import { Breadcrumbs } from '../components/Layout'
import { href } from '../lib/router'

// Policy summaries. Final wording must be reviewed by VoxBooths's legal counsel before launch.
const PAGES: Record<string, { title: string; body: string[] }> = {
  'buyer-promise': { title: 'VoxBooths Buyer Promise', body: [
    'Every shop on VoxBooths follows marketplace-wide minimum standards for shipping, returns and refunds, on top of its own shop policies.',
    'If your order does not arrive, arrives damaged, or is not as described, contact the maker from your order page. If you can’t resolve it together within 3 business days, email support@voxbazaar.com and our team will step in.',
    'Makers must ship within the processing time shown on the listing. If an order will be late, the maker must tell you and offer a new date or a full refund.',
    'Payments are processed by Stripe. VoxBooths never sees or stores your card number.',
  ] },
  'shipping-returns': { title: 'Shipping & returns', body: [
    'Each maker ships from their own studio, so an order from several shops arrives in separate packages with separate tracking numbers.',
    'Shipping is calculated per shop at checkout. Some makers offer free shipping over a set amount or free local pickup.',
    'Return windows are set by each shop and shown on every listing. Personalized and made-to-order items are usually final sale unless they arrive damaged or not as described.',
  ] },
  'prohibited-items': { title: 'Prohibited items', body: [
    'VoxBooths is a marketplace for handmade, personalized, vintage and independent products. The following are not allowed:',
    '• Counterfeit, trademark-infringing or intellectual-property-infringing items. • Illegal, unsafe or recalled products. • Restricted cosmetics and health products. • Alcohol, tobacco, weapons and other restricted goods. • Food products (not accepted at launch while state cottage-food rules are reviewed).',
    'Listings that break these rules are removed, and repeat violations can lead to shop suspension.',
  ] },
  'seller-policy': { title: 'Seller policy', body: [
    'Sellers must be US-based at launch and submit their identity and business details in My Shop Dashboard, which the VoxBooths team reviews. These include the details the INFORM Consumers Act requires of high-volume sellers.',
    'Payouts are made through Stripe Connect to the seller’s verified bank account. VoxBooths deducts its platform fee from each successful sale.',
    'A sale is paid out once the order is delivered or picked up. Payouts to new shops may be held for a short period, and payouts to a shop are paused while one of its orders has an open payment dispute (chargeback).',
    'Home-based sellers: your residential address is never displayed publicly. Buyers see your city and state only.',
    'Sellers must describe items accurately, ship within the stated processing time, and respond to buyer messages within 2 business days.',
  ] },
  report: { title: 'Report a listing or shop', body: ['Use “Report this item” on any product page or “Report this shop” on a booth page. Reports are reviewed by the VoxBooths trust and safety team, usually within 2 business days.'] },
  about: { title: 'About VoxBooths', body: ['VoxBooths is an online marketplace where independent makers, home-based businesses and small brands open their own branded storefronts and reach buyers across the United States.', 'VoxBooths is a Voxlumedia company based in Virginia.'] },
  privacy: { title: 'Privacy', body: ['We collect only what we need to process orders, protect accounts and comply with the law. Card data is handled by Stripe. We never sell your personal information.'] },
  terms: { title: 'Terms of use', body: ['By using VoxBooths you agree to our marketplace rules, Buyer Promise, Seller Policy and Prohibited Items Policy.'] },
  contact: { title: 'Contact', body: ['Questions about an order? Message the maker from your order page first. For anything else, email support@voxbazaar.com.'] },
}

export function HelpPage({ topic }: { topic: string }) {
  const page = PAGES[topic]
  if (!page) return <NotFound />
  return <div className="vb-container vb-page vb-legal vb-help">
    <Breadcrumbs items={[{ name: 'Help', path: '/help/buyer-promise' }, { name: page.title }]} />
    <div className="vb-help-grid">
      <nav aria-label="Help topics" className="vb-help-nav">{Object.entries(PAGES).map(([k, p]) => <a key={k} href={href('/help/' + k)} className={k === topic ? 'active' : ''}>{p.title}</a>)}</nav>
      <article><h1>{page.title}</h1>{page.body.map((b, i) => <p key={i}>{b}</p>)}</article>
    </div>
  </div>
}

export function NotFound() {
  return <div className="vb-container vb-message vb-notfound"><Search size={42} /><h1>We couldn’t find that page</h1><p>The link may be broken, or the page may have moved.</p><a href={href('/')} className="vb-button">Back to home</a></div>
}
