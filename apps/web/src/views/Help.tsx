'use client'
import { Search } from 'lucide-react'
import { Breadcrumbs } from '../components/Layout'
import { href } from '../lib/router'
import { useLocale, useT } from '../i18n'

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

// Arabic text of the same pages, for convenience. The English text is binding (said on every Arabic page).
const PAGES_AR: Record<keyof typeof PAGES, { title: string; body: string[] }> = {
  'buyer-promise': { title: 'ضمان المشتري من VoxBooths', body: [
    'يلتزم كل متجر على VoxBooths بحدّ أدنى من المعايير على مستوى السوق للشحن والإرجاع والاسترداد، إضافةً إلى سياسات متجره الخاصة.',
    'إذا لم يصلك طلبك، أو وصل تالفًا، أو لم يكن مطابقًا للوصف، فتواصل مع الحرفي من صفحة طلبك. وإذا لم تتمكنا من حل المشكلة معًا خلال 3 أيام عمل، فراسل support@voxbazaar.com وسيتدخل فريقنا.',
    'يجب على الحرفيين الشحن خلال مدة التجهيز المعروضة في صفحة المنتج. وإذا كان الطلب سيتأخر، فعلى الحرفي إبلاغك وعرض موعد جديد أو استرداد كامل.',
    'تتم معالجة المدفوعات عبر Stripe. لا ترى VoxBooths رقم بطاقتك ولا تحفظه.',
  ] },
  'shipping-returns': { title: 'الشحن والإرجاع', body: [
    'يشحن كل حرفي من مشغله الخاص، لذا يصل الطلب من عدة متاجر في طرود منفصلة بأرقام تتبع منفصلة.',
    'تُحسب تكلفة الشحن لكل متجر عند الدفع. يقدّم بعض الحرفيين شحنًا مجانيًا فوق مبلغ معيّن أو استلامًا محليًا مجانيًا.',
    'يحدد كل متجر مدة الإرجاع وتظهر في صفحة كل منتج. المنتجات المخصّصة والمصنوعة حسب الطلب تكون عادةً بيعًا نهائيًا إلا إذا وصلت تالفة أو غير مطابقة للوصف.',
  ] },
  'prohibited-items': { title: 'المنتجات المحظورة', body: [
    'VoxBooths سوق للمنتجات اليدوية والمخصّصة والعتيقة والمستقلة. ولا يُسمح بما يلي:',
    '• المنتجات المقلّدة أو المنتهِكة للعلامات التجارية أو للملكية الفكرية. • المنتجات غير القانونية أو غير الآمنة أو المسحوبة من السوق. • مستحضرات التجميل والمنتجات الصحية المقيّدة. • الكحول والتبغ والأسلحة وغيرها من السلع المقيّدة. • المنتجات الغذائية (غير مقبولة عند الإطلاق ريثما تُراجَع قواعد الأغذية المنزلية في الولايات).',
    'تُزال المنتجات التي تخالف هذه القواعد، وقد يؤدي تكرار المخالفات إلى إيقاف المتجر.',
  ] },
  'seller-policy': { title: 'سياسة البائع', body: [
    'يجب أن يكون البائعون مقيمين في الولايات المتحدة عند الإطلاق، وأن يقدّموا بيانات هويتهم ونشاطهم التجاري في لوحة متجري ليراجعها فريق VoxBooths. وتشمل هذه البيانات ما يشترطه قانون INFORM للمستهلكين على البائعين ذوي الحجم الكبير.',
    'تُدفع المستحقات عبر Stripe Connect إلى الحساب المصرفي الموثّق للبائع. تخصم VoxBooths رسوم المنصة من كل عملية بيع ناجحة.',
    'تُدفع مستحقات البيع بعد توصيل الطلب أو استلامه. قد تُحتجز مستحقات المتاجر الجديدة لفترة قصيرة، وتتوقف مستحقات المتجر مؤقتًا ما دام لأحد طلباته نزاع دفع مفتوح (استرجاع مبلغ).',
    'البائعون من المنازل: لا يُعرض عنوان سكنك علنًا أبدًا. يرى المشترون مدينتك وولايتك فقط.',
    'يجب على البائعين وصف المنتجات بدقة، والشحن خلال مدة التجهيز المعلنة، والرد على رسائل المشترين خلال يومَي عمل.',
  ] },
  report: { title: 'الإبلاغ عن منتج أو متجر', body: ['استخدم «الإبلاغ عن هذا المنتج» في أي صفحة منتج أو «الإبلاغ عن هذا المتجر» في صفحة الكشك. يراجع فريق الثقة والأمان في VoxBooths البلاغات، عادةً خلال يومَي عمل.'] },
  about: { title: 'من نحن', body: ['VoxBooths سوق إلكتروني يفتح فيه الحرفيون المستقلون والأعمال المنزلية والعلامات الصغيرة واجهات متاجرهم الخاصة ويصلون إلى المشترين في أنحاء الولايات المتحدة.', 'VoxBooths إحدى شركات Voxlumedia ومقرها ولاية فرجينيا.'] },
  privacy: { title: 'الخصوصية', body: ['نجمع فقط ما نحتاجه لمعالجة الطلبات وحماية الحسابات والامتثال للقانون. تتولى Stripe بيانات البطاقات. ولا نبيع معلوماتك الشخصية أبدًا.'] },
  terms: { title: 'شروط الاستخدام', body: ['باستخدامك VoxBooths فإنك توافق على قواعد السوق وضمان المشتري وسياسة البائع وسياسة المنتجات المحظورة.'] },
  contact: { title: 'اتصل بنا', body: ['لديك سؤال عن طلب؟ راسل الحرفي من صفحة طلبك أولًا. ولأي شيء آخر، راسل support@voxbazaar.com.'] },
}

export function HelpPage({ topic }: { topic: string }) {
  const t = useT(), locale = useLocale()
  const pages = locale === 'ar' ? PAGES_AR : PAGES
  const page = pages[topic as keyof typeof PAGES]
  if (!page) return <NotFound />
  return <div className="vb-container vb-page vb-legal vb-help">
    <Breadcrumbs items={[{ name: t('help.help'), path: '/help/buyer-promise' }, { name: page.title }]} />
    <div className="vb-help-grid">
      <nav aria-label={t('help.topics')} className="vb-help-nav">{Object.entries(pages).map(([k, p]) => <a key={k} href={href('/help/' + k)} className={k === topic ? 'active' : ''}>{p.title}</a>)}</nav>
      <article><h1>{page.title}</h1>{locale !== 'en' && <p className="rounded-xl bg-canvas p-3 text-sm text-muted">{t('help.binding')}</p>}{page.body.map((b, i) => <p key={i}>{b}</p>)}</article>
    </div>
  </div>
}

export function NotFound() {
  const t = useT()
  return <div className="vb-container vb-message vb-notfound"><Search size={42} /><h1>{t('nf.title')}</h1><p>{t('nf.body')}</p><a href={href('/')} className="vb-button">{t('nf.home')}</a></div>
}
