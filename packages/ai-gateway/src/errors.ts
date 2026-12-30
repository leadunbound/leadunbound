export type GatewayCode = 'blocked_destination' | 'not_configured' | 'unreachable' | 'timeout' | 'cancelled' | 'invalid_response';

export class GatewayError extends Error {
  override readonly name = 'GatewayError';

  constructor(readonly code: GatewayCode) {
    super(code);
  }
}
