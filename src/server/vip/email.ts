import { normalizeEmail } from '@shared/index';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailSendResult {
  ok: boolean;
  id?: string;
  error?: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export interface RecordedEmailMessage extends EmailMessage {
  sentAt: string;
}

export class InMemoryEmailSender implements EmailSender {
  readonly sent: RecordedEmailMessage[] = [];
  private readonly nowIso: () => string;

  constructor(nowIso: () => string = () => new Date().toISOString()) {
    this.nowIso = nowIso;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const normalized: RecordedEmailMessage = {
      ...message,
      to: normalizeEmail(message.to),
      sentAt: this.nowIso(),
    };
    this.sent.push(normalized);
    return { ok: true, id: `mem_${this.sent.length}` };
  }

  getLastMessageFor(email: string): RecordedEmailMessage | undefined {
    const normalized = normalizeEmail(email);
    for (let i = this.sent.length - 1; i >= 0; i -= 1) {
      const msg = this.sent[i];
      if (msg && msg.to === normalized) {
        return msg;
      }
    }
    return undefined;
  }

  clear(): void {
    this.sent.length = 0;
  }
}

export interface ResendEmailSenderOptions {
  apiKey: string;
  from: string;
  endpoint?: string;
  fetchFn?: typeof fetch;
}

const DEFAULT_RESEND_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_RESEND_FROM = 'JOMO <no-reply@jomo.dev>';

export class ResendEmailSender implements EmailSender {
  private readonly apiKey: string;
  private readonly from: string;
  private readonly endpoint: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: ResendEmailSenderOptions) {
    this.apiKey = options.apiKey.trim();
    this.from = options.from.trim() || DEFAULT_RESEND_FROM;
    this.endpoint = options.endpoint?.trim() || DEFAULT_RESEND_ENDPOINT;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const payload: Record<string, unknown> = {
      from: this.from,
      to: [normalizeEmail(message.to)],
      subject: message.subject,
      text: message.text,
    };
    if (message.html) {
      payload.html = message.html;
    }

    try {
      const response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errBody = (await response.text()).slice(0, 300);
        return {
          ok: false,
          error: `Resend API error (${response.status}): ${errBody || response.statusText}`,
        };
      }

      const data = (await response.json().catch(() => ({}))) as { id?: string };
      return { ok: true, id: data.id };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Resend network error',
      };
    }
  }
}

export class UnconfiguredEmailSender implements EmailSender {
  async send(_message: EmailMessage): Promise<EmailSendResult> {
    return {
      ok: false,
      error: 'RESEND_API_KEY is not configured in production',
    };
  }
}

export function createDefaultEmailSender(
  env: Record<string, string | undefined> = process.env,
  fetchFn?: typeof fetch,
): EmailSender {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (apiKey) {
    const from = env.RESEND_FROM_EMAIL?.trim() || DEFAULT_RESEND_FROM;
    return new ResendEmailSender({ apiKey, from, fetchFn });
  }
  const isProduction = env.VERCEL === '1' || env.NODE_ENV === 'production';
  if (isProduction) {
    return new UnconfiguredEmailSender();
  }
  return new InMemoryEmailSender();
}
