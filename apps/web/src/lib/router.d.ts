export function useRouterBridge(): unknown
export function useRoute(): { pathname: string; params: URLSearchParams; key: string }
export function href(path: string): string
/** `scroll: false` keeps the scroll position on a replace (Load more). */
export function navigate(path: string, options?: { replace?: boolean; scroll?: boolean }): void
export function match(pattern: string, pathname: string): Record<string, string> | null
export function withQuery(path: string, query: Record<string, unknown>): string
