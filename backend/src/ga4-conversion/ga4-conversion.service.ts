import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CredentialsReader, CredentialsService, envCredentials } from '../credentials/credentials.service';
import { Ga4OrderLine, ga4PurchaseBody } from './ga4-purchase';

/**
 * GA4 purchases sent from the server (Measurement Protocol), once Paystack says an order is paid.
 *
 * The browser sends `purchase` only from the confirmation page, so GA missed a sale whenever the shopper closed the tab after paying, or an
 * ad blocker stopped the tag. This sends every paid website order. When the browser did send it too, GA keeps one: both carry the order
 * number as transaction_id and the shopper's own client id (saved at checkout).
 *
 * Off until GA4_API_SECRET is set (Portal > Settings > Google Analytics). The measurement ID defaults to the website tag's. Fire and forget, like the X and
 * TikTok reports: a payment never waits on Google or fails because of it.
 */
@Injectable()
export class Ga4ConversionService {
  private readonly logger = new Logger(Ga4ConversionService.name);
  constructor(@Optional() @Inject(CredentialsService) private readonly creds: CredentialsReader = envCredentials) {}

  /** Settings' value, else the website tag's own ID: the two must be the same stream for GA to match the purchases. */
  private get measurementId() {
    return this.creds.get('GA4_MEASUREMENT_ID') || (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? '').trim();
  }
  private get apiSecret() {
    return this.creds.get('GA4_API_SECRET');
  }
  get configured() {
    return Boolean(this.measurementId && this.apiSecret);
  }

  /** debug: send to GA's validation endpoint instead, which answers with what is wrong and records nothing. */
  url(debug = false) {
    const q = new URLSearchParams({ measurement_id: this.measurementId, api_secret: this.apiSecret });
    return `https://www.google-analytics.com/${debug ? 'debug/' : ''}mp/collect?${q}`;
  }

  async trackPurchase(order: { orderNumber: string; amountPaid: number; voucherCode?: string | null; gaClientId?: string | null; lines: Ga4OrderLine[] }) {
    if (!this.configured) return false;
    try {
      const response = await fetch(this.url(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ga4PurchaseBody(order)),
      });
      // GA answers 2xx for anything it accepted the shape of; a wrong secret is also 2xx and simply never shows up.
      if (!response.ok) {
        this.logger.warn(`GA4 purchase for ${order.orderNumber} answered ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      this.logger.warn(`GA4 purchase for ${order.orderNumber} not sent: ${(error as Error).message}`);
      return false;
    }
  }
}
