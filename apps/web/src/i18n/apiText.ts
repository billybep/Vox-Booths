// Arabic wording for text that reaches buyer pages in English from outside the dictionary: API error messages,
// field messages, quote problems and the shared error-card wording (src/lib/errorDisplay.ts, src/lib/apiErrors.ts).
// Keyed by the exact English text, so English pages are untouched and any text not listed is shown as sent.
// Values sent back to the API never pass through here.
import type { Locale } from './config'

const AR: Record<string, string> = {
  // Error cards (errorDisplay.ts, ui.tsx)
  'Something went wrong. Please try again.': 'حدث خطأ ما. يُرجى المحاولة مرة أخرى.',
  'We couldn’t load this right now. Please try again in a moment.': 'تعذّر تحميل هذا الآن. يُرجى المحاولة بعد قليل.',
  'Something went wrong': 'حدث خطأ ما',
  'You appear to be offline': 'يبدو أنك غير متصل بالإنترنت',
  'We couldn’t find that': 'لم نتمكن من العثور على ذلك',
  'You don’t have access to this page': 'ليست لديك صلاحية الوصول إلى هذه الصفحة',
  'Browse the marketplace': 'تصفّح السوق',
  'Please check the highlighted fields.': 'يُرجى مراجعة الحقول المحددة.',
  'Check your connection and try again.': 'تحقق من اتصالك وحاول مرة أخرى.',
  // Auth
  'Email or password is incorrect.': 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  'Sign-in was superseded. Please try again.': 'تم استبدال جلسة تسجيل الدخول. يُرجى المحاولة مرة أخرى.',
  'Enter your staff authenticator code.': 'أدخل رمز تطبيق المصادقة الخاص بالموظفين.',
  'The authenticator code is invalid or expired.': 'رمز المصادقة غير صالح أو منتهي الصلاحية.',
  'This reset link is invalid or expired.': 'رابط إعادة التعيين غير صالح أو منتهي الصلاحية.',
  'Authentication is temporarily unavailable. Please try again.': 'تسجيل الدخول غير متاح مؤقتًا. يُرجى المحاولة مرة أخرى.',
  'This action is temporarily unavailable. Please try again.': 'هذا الإجراء غير متاح مؤقتًا. يُرجى المحاولة مرة أخرى.',
  'Please complete the security check and try again.': 'يُرجى إكمال التحقق الأمني والمحاولة مرة أخرى.',
  'Complete the security check': 'أكمل التحقق الأمني',
  'An account with those details already exists.': 'يوجد حساب بهذه البيانات بالفعل.',
  'Too many attempts. Please wait before trying again.': 'محاولات كثيرة جدًا. يُرجى الانتظار قبل المحاولة مرة أخرى.',
  'This account has been disabled.': 'تم تعطيل هذا الحساب.',
  'Password reset is temporarily unavailable. Please try again later.': 'إعادة تعيين كلمة المرور غير متاحة مؤقتًا. يُرجى المحاولة لاحقًا.',
  'Enter your name': 'أدخل اسمك',
  'Enter a valid email address': 'أدخل بريدًا إلكترونيًا صالحًا',
  'At least 8 characters with a letter and a number': '8 أحرف على الأقل، منها حرف ورقم',
  'An account with this email already exists. Sign in instead.': 'يوجد حساب بهذا البريد الإلكتروني بالفعل. سجّل الدخول بدلًا من ذلك.',
  'Passwords do not match.': 'كلمتا المرور غير متطابقتين.',
  'Passwords do not match': 'كلمتا المرور غير متطابقتين',
  'Please accept the Terms and Privacy Policy to continue.': 'يُرجى قبول الشروط وسياسة الخصوصية للمتابعة.',
  // Checkout and orders: field messages
  'Enter a valid ZIP code': 'أدخل رمزًا بريديًا صالحًا',
  'Enter your city': 'أدخل مدينتك',
  'Enter your full name': 'أدخل اسمك الكامل',
  'Enter your street address': 'أدخل عنوان الشارع',
  'Select a state': 'اختر ولاية',
  'Your bag is empty': 'حقيبتك فارغة',
  'Enter your email so the maker can reply': 'أدخل بريدك الإلكتروني ليتمكن الحرفي من الرد',
  'Write a message': 'اكتب رسالة',
  'Keep messages under 2,000 characters': 'اجعل الرسالة أقل من 2,000 حرف',
  'Keep your review under 2,000 characters': 'اجعل مراجعتك أقل من 2,000 حرف',
  'Choose 1 to 5 stars': 'اختر من نجمة إلى 5 نجوم',
  'Choose a reason': 'اختر سببًا',
  'Choose a photo': 'اختر صورة',
  'Choose a file': 'اختر ملفًا',
  'Use a JPG, PNG or WebP photo under 10 MB': 'استخدم صورة JPG أو PNG أو WebP أقل من 10 ميغابايت',
  'This item is not part of the order': 'هذا المنتج ليس ضمن الطلب',
  // Quote problems (apps/api/src/lib/quote.ts)
  'This item is no longer available.': 'هذا المنتج لم يعد متاحًا.',
  'Personalization is required for this item.': 'التخصيص مطلوب لهذا المنتج.',
  'Personalization is too long.': 'نص التخصيص طويل جدًا.',
  'This item cannot be personalized.': 'لا يمكن تخصيص هذا المنتج.',
  'Sold out.': 'نفدت الكمية.',
  // Checkout wording (src/lib/apiErrors.ts)
  'Checkout requires HTTPS or http://localhost. Nothing was submitted.': 'يتطلب الدفع اتصال HTTPS. لم يُرسَل أي شيء.',
  'The original checkout retry key is required. Use the same browser and checkout details.': 'مفتاح إعادة المحاولة الأصلي مطلوب. استخدم المتصفح نفسه وبيانات الدفع نفسها.',
  'No matching checkout was found. Enter the original details or review your bag. No new order was created by this recovery attempt.': 'لم يُعثر على عملية دفع مطابقة. أدخل البيانات الأصلية أو راجع حقيبتك. لم تُنشئ محاولة الاسترداد هذه طلبًا جديدًا.',
  'Checkout isn’t available right now. Your bag is saved. Retry this checkout later to check the existing attempt.': 'الدفع غير متاح الآن. حقيبتك محفوظة. أعد المحاولة لاحقًا للتحقق من المحاولة الحالية.',
  'We could not confirm the checkout response. Check your connection, then retry with the same details to recover your order.': 'تعذّر تأكيد استجابة الدفع. تحقق من اتصالك، ثم أعد المحاولة بالبيانات نفسها لاسترداد طلبك.',
  'Payment setup could not be confirmed. Retry with the same details to check the existing checkout.': 'تعذّر تأكيد إعداد الدفع. أعد المحاولة بالبيانات نفسها للتحقق من عملية الدفع الحالية.',
  'This checkout reservation has ended. Start a new checkout to reserve your items again.': 'انتهى حجز عملية الدفع هذه. ابدأ عملية دفع جديدة لحجز منتجاتك مرة أخرى.',
  'These details do not match the saved checkout. Review your bag and contact details before trying again.': 'هذه البيانات لا تطابق عملية الدفع المحفوظة. راجع حقيبتك وبيانات التواصل قبل المحاولة مرة أخرى.',
  'Too many checkout attempts. Wait a few minutes, then retry with the same details.': 'محاولات دفع كثيرة جدًا. انتظر بضع دقائق، ثم أعد المحاولة بالبيانات نفسها.',
  'This checkout needs a payment review. Please contact VoxBooths support before starting another order.': 'تحتاج عملية الدفع هذه إلى مراجعة. يُرجى التواصل مع دعم VoxBooths قبل بدء طلب آخر.',
  'Your browser could not save checkout retry information. Enable site storage and try again.': 'تعذّر على متصفحك حفظ بيانات إعادة المحاولة. فعّل تخزين الموقع وحاول مرة أخرى.',
  'Update your browser to use secure checkout, then try again.': 'حدّث متصفحك لاستخدام الدفع الآمن، ثم حاول مرة أخرى.',
  'A shipping rate you chose has expired. We loaded fresh rates: review them, then place your order again.': 'انتهت صلاحية سعر الشحن الذي اخترته. حمّلنا أسعارًا جديدة: راجعها ثم أكمل طلبك مرة أخرى.',
  'Shipping rates changed with your bag or address. We loaded fresh rates: review them, then place your order again.': 'تغيّرت أسعار الشحن مع حقيبتك أو عنوانك. حمّلنا أسعارًا جديدة: راجعها ثم أكمل طلبك مرة أخرى.',
  'Payment is temporarily unavailable. Your existing order is saved. Try resuming it later.': 'الدفع غير متاح مؤقتًا. طلبك الحالي محفوظ. حاول استئنافه لاحقًا.',
  'Payment recovery could not be confirmed. Try resuming this order again.': 'تعذّر تأكيد استرداد الدفع. حاول استئناف هذا الطلب مرة أخرى.',
  'Payment could not be confirmed. Please try again.': 'تعذّر تأكيد الدفع. يُرجى المحاولة مرة أخرى.',
  'Could not load the secure payment form. Retry loading payment.': 'تعذّر تحميل نموذج الدفع الآمن. أعد تحميل الدفع.',
}

/** Patterns for messages that carry a value. The value keeps its own direction. */
const AR_PATTERNS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^Only (\d+) left\.$/, (m) => `بقي ${m[1]} فقط.`],
  [/^Choose a (.+)\.$/, (m) => `اختر \u2068${m[1]}\u2069.`],
  [/^“(.+)” just sold out\.$/, (m) => `نفدت كمية «\u2068${m[1]}\u2069» للتو.`],
]

/** The text in the reader's language when it is known; otherwise exactly as given. */
export function apiText(locale: Locale, text: string): string
export function apiText(locale: Locale, text: string | undefined | null): string | undefined | null
export function apiText(locale: Locale, text: string | undefined | null) {
  if (locale !== 'ar' || !text) return text
  if (AR[text]) return AR[text]
  for (const [re, fn] of AR_PATTERNS) { const m = text.match(re); if (m) return fn(m) }
  return text
}

/** The same error with its message and field messages in the reader's language (status and code unchanged). */
export function localizeError<T extends { message?: string; details?: { field?: string; message: string }[] } | null | undefined>(locale: Locale, error: T): T {
  if (locale !== 'ar' || !error || typeof error !== 'object') return error
  return { ...error, message: apiText(locale, error.message), ...(Array.isArray(error.details) ? { details: error.details.map((d) => ({ ...d, message: apiText(locale, d.message) })) } : {}) }
}

/** For the unit test: every key is the exact English text it replaces. */
export const API_TEXT_AR = AR
