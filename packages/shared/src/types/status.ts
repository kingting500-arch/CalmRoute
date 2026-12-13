export type CircuitMode = 'closed' | 'open' | 'half-open';

export interface GatewayStatus {
  configured: boolean;
  /** Breaker state on the serving process. Reading status never triggers a probe. */
  circuitBreaker: { responses: CircuitMode; chat: CircuitMode };
  lastHour: {
    count: number;
    /** Fraction of successful gateway calls, or null when no calls were made. */
    successRate: number | null;
    avgLatencyMs: number | null;
  };
}
