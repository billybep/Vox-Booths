// English source text for the buyer storefront. ar.ts must have every key (the type checks it).
// Official UI terms (PDF §8) keep their English wording here.
export const en = {
  // Language switcher
  'lang.label': 'Language',
  'lang.change': 'Change language, current: {name}',

  // Navigation (official terms)
  'nav.shopAll': 'Shop All',
  'nav.bazaarDays': 'Bazaar Days',
  'nav.meetMakers': 'Meet the Makers',
  'nav.shopLocal': 'Shop Local Makers',
  'nav.openShop': 'Open Your Shop',
  'nav.myShop': 'My Shop',
  'nav.myShopDashboard': 'My Shop Dashboard',
  'nav.marketplaceAdmin': 'Marketplace Admin',
  'nav.discoverShop': 'Discover & Shop',
  'nav.byCategory': 'Shop by category',
  'nav.main': 'Main',
  'nav.home': 'Home',
  'nav.skip': 'Skip to main content',

  // Header
  'header.openMenu': 'Open menu',
  'header.closeMenu': 'Close menu',
  'header.menu': 'Menu',
  'header.openSearch': 'Open search',
  'header.saved': 'Saved items ({count})',
  'header.bag': 'Bag with {count} items',
  'header.bagOne': 'Bag with 1 item',
  'header.hi': 'Hi, {name}',
  'header.welcome': 'Welcome to VoxBooths',
  'theme.toLight': 'Switch to light theme',
  'theme.toDark': 'Switch to dark theme',
  'theme.light': 'Light theme',
  'theme.dark': 'Dark theme',

  // Search
  'search.label': 'Search handmade products, gifts and makers',
  'search.placeholder': 'Search makers…',
  'search.submit': 'Search',
  'search.suggestions': 'Suggestions',
  'search.maker': 'Maker',
  'search.category': 'Category',
  'search.seeAll': 'See all results for “{q}”',

  // Account
  'account.signIn': 'Sign in',
  'account.createAccount': 'Create account',
  'account.signOut': 'Sign out',
  'account.myOrders': 'My Orders',
  'account.messages': 'Messages',
  'account.saved': 'Saved items',
  'account.following': 'Following',
  'account.yours': 'Your account',

  // Menu sheet sections
  'menu.sell': 'Sell on VoxBooths',
  'menu.help': 'Help',

  // Help links
  'help.buyerPromise': 'Buyer Promise',
  'help.shippingReturns': 'Shipping & returns',
  'help.prohibited': 'Prohibited items',
  'help.report': 'Report a listing',
  'help.contact': 'Contact',
  'help.sellerPolicy': 'Seller policy',
  'help.about': 'About',
  'help.terms': 'Terms',
  'help.privacy': 'Privacy',

  // Footer
  'footer.tagline': 'The online market day for independent US makers. Your Business. Your Booth. Your Marketplace.',
  'footer.shop': 'Shop',
  'footer.sell': 'Sell',
  'footer.help': 'Help',
  'footer.account': 'Account',
  'footer.personalized': 'Personalized gifts',
  'footer.founding': 'Founding Makers',
  'footer.payments': 'Payment methods',
  'footer.region': 'United States · USD',
  'footer.rights': '© {year} VoxBooths by Voxlumedia',

  // Phone tab bar
  'tabs.label': 'Mobile navigation',
  'tabs.home': 'Home',
  'tabs.shop': 'Shop',
  'tabs.live': 'Live',
  'tabs.saved': 'Saved',
  'tabs.account': 'Account',
  'tabs.badge': '{name}, {count} items',

  // Shared
  'common.viewAll': 'View all',
  'common.breadcrumb': 'Breadcrumb',
} as const

export type MessageKey = keyof typeof en
