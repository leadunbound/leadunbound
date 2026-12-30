export type FetchErrorCode =
  | 'blocked_url'
  | 'blocked_address'
  | 'robots_disallowed'
  | 'robots_unavailable'
  | 'too_many_redirects'
  | 'http_status'
  | 'unsupported_content'
  | 'too_large'
  | 'invalid_xml'
  | 'timeout'
  | 'cancelled'
  | 'unreachable';

/** Carries a code only: a URL, header or body may hold a secret and must not reach a log. */
export class FetchError extends Error {
  constructor(readonly code: FetchErrorCode) {
    super(code);
    this.name = 'FetchError';
  }
}
