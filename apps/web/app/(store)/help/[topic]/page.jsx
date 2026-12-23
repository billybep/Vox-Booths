import { getLocale } from '../../../../src/i18n/server'
import { HelpPage } from '../../../../src/views/Help'
const TITLES = { 'buyer-promise': 'Buyer Promise', 'shipping-returns': 'Shipping & returns', 'prohibited-items': 'Prohibited items', 'seller-policy': 'Seller policy', report: 'Report a listing', about: 'About', privacy: 'Privacy', terms: 'Terms', contact: 'Contact' }
// Arabic titles of the same topics (the page body says the English text is binding).
const TITLES_AR = { 'buyer-promise': 'ضمان المشتري', 'shipping-returns': 'الشحن والإرجاع', 'prohibited-items': 'المنتجات المحظورة', 'seller-policy': 'سياسة البائع', report: 'الإبلاغ عن منتج', about: 'من نحن', privacy: 'الخصوصية', terms: 'الشروط', contact: 'اتصل بنا' }
export async function generateMetadata({ params }) {
  const { topic } = await params
  const ar = (await getLocale()) === 'ar'
  return { title: (ar ? TITLES_AR : TITLES)[topic] || (ar ? 'المساعدة' : 'Help') }
}
export default async function Page({ params }) { const { topic } = await params; return <HelpPage topic={topic} /> }
