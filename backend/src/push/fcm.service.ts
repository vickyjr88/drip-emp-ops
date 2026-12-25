import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { App } from 'firebase-admin/app';
import type { Messaging, Message, MulticastMessage } from 'firebase-admin/messaging';
import { ALL_TOPIC, DEAD_TOKEN_CODES, PushContent, normaliseContent } from './push-rules';

export const ANDROID_CHANNEL_ID = 'drip_emporium_default';
const APP_NAME = 'drip-push';

export type TokenResult = { token: string; ok: boolean; dead: boolean; error?: string };

/**
 * Firebase Cloud Messaging, through firebase-admin and the drip-emporium-store service account that FIREBASE_SERVICE_ACCOUNT_PATH points at
 * (the same key the Firestore migration uses; it is copied into the image from backend/secrets/ and never committed).
 * Without the key every send answers "not configured" instead of throwing.
 */
@Injectable()
export class FcmService {
  private readonly logger = new Logger(FcmService.name);
  private messaging: Messaging | null | undefined;
  private problem: string | null = null;

  get isConfigured(): boolean {
    return Boolean(this.client());
  }

  get configurationProblem(): string | null {
    this.client();
    return this.problem;
  }

  /** For tests: use this messaging instead of a real Firebase app. */
  useMessaging(messaging: Pick<Messaging, 'send' | 'sendEachForMulticast'> | null) {
    this.messaging = messaging as Messaging | null;
    this.problem = messaging ? null : 'Firebase is not configured.';
  }

  private client(): Messaging | null {
    if (this.messaging !== undefined) return this.messaging;
    const path = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
    const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    if (!path && !inline) {
      this.problem = 'FIREBASE_SERVICE_ACCOUNT_PATH is not set on this server.';
      this.messaging = null;
      return null;
    }
    try {
      // Loaded lazily so a server without the key, or a test, never touches Firebase.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { cert, getApps, initializeApp } = require('firebase-admin/app') as typeof import('firebase-admin/app');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { getMessaging } = require('firebase-admin/messaging') as typeof import('firebase-admin/messaging');
      const raw = inline ? Buffer.from(inline, inline.startsWith('{') ? 'utf8' : 'base64').toString('utf8') : readFileSync(resolve(path!), 'utf8');
      const account = JSON.parse(raw);
      const app: App = getApps().find((a) => a.name === APP_NAME) ?? initializeApp({ credential: cert(account), projectId: account.project_id }, APP_NAME);
      this.messaging = getMessaging(app);
      this.problem = null;
      this.logger.log(`Push ready for Firebase project ${account.project_id}`);
    } catch (error) {
      // Never log the key's contents: only that it could not be used.
      this.problem = `The Firebase service account could not be loaded (${(error as Error).message.split('\n')[0].slice(0, 120)}).`;
      this.logger.error(this.problem);
      this.messaging = null;
    }
    return this.messaging;
  }

  private payload(content: PushContent, data: Record<string, string> = {}) {
    const c = normaliseContent(content);
    const allData: Record<string, string> = { title: c.title, body: c.body, ...(c.link ? { link: c.link } : {}), ...data };
    return {
      notification: { title: c.title, body: c.body, ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}) },
      data: allData,
      android: {
        priority: 'high' as const,
        notification: { channelId: ANDROID_CHANNEL_ID, ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}) },
      },
      apns: {
        payload: { aps: { sound: 'default', 'mutable-content': 1 } },
        ...(c.imageUrl ? { fcmOptions: { imageUrl: c.imageUrl } } : {}),
      },
    };
  }

  /** Sends to the "all" topic. FCM accepts or refuses the message; it does not say how many phones it reached. */
  async sendToAll(content: PushContent, data?: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    const messaging = this.client();
    if (!messaging) return { ok: false, error: this.problem ?? 'Firebase is not configured.' };
    try {
      await messaging.send({ ...this.payload(content, data), topic: ALL_TOPIC } as Message);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  }

  /** Sends to each token, 500 at a time, and says what happened to each. */
  async sendToTokens(tokens: string[], content: PushContent, data?: Record<string, string>): Promise<{ results: TokenResult[]; error?: string }> {
    const messaging = this.client();
    if (!messaging) return { results: tokens.map((token) => ({ token, ok: false, dead: false, error: 'not configured' })), error: this.problem ?? 'Firebase is not configured.' };
    const results: TokenResult[] = [];
    for (let i = 0; i < tokens.length; i += 500) {
      const batch = tokens.slice(i, i + 500);
      try {
        const response = await messaging.sendEachForMulticast({ ...this.payload(content, data), tokens: batch } as MulticastMessage);
        response.responses.forEach((r, index) => {
          const code = r.error?.code ?? '';
          results.push({ token: batch[index], ok: r.success, dead: !r.success && DEAD_TOKEN_CODES.has(code), ...(r.success ? {} : { error: code || r.error?.message || 'failed' }) });
        });
      } catch (error) {
        const text = errorText(error);
        batch.forEach((token) => results.push({ token, ok: false, dead: false, error: text }));
      }
    }
    return { results };
  }
}

function errorText(error: unknown): string {
  const e = error as { code?: string; message?: string };
  return [e?.code, e?.message].filter(Boolean).join(': ').slice(0, 300) || 'send failed';
}
