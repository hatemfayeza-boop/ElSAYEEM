import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { DEFAULT_SITE_DATA } from './src/data/defaultSiteData.ts';
import type {
  CompanySettings,
  ContactSubmission,
  EmailDeliveryResult,
  KnowledgeBaseEntry,
  Language,
  PreferredChannel,
  PublicSiteData,
  ServiceItem,
} from './src/shared/types.ts';

dotenv.config();

const PORT = 3000;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'site-store.json');
const RECIPIENT_EMAIL = process.env.CONTACT_RECIPIENT_EMAIL?.trim() || 'hatem.fayez.a@gmail.com';
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const TIMO_ESCALATION_TEXT: Record<Language, string> = {
  ar: 'لا أملك إجابة مؤكدة ومحدّثة عن هذا السؤال، ولا أريد أن أقدم لك معلومة غير دقيقة. اترك وسيلة التواصل المناسبة، وسيتواصل معك أحد أعضاء الفريق خلال ٢٤ ساعة.',
  en: 'I don’t have a confirmed, up-to-date answer to this question, and I don’t want to give you inaccurate information. Leave your preferred contact details, and a team member will get back to you within 24 hours.',
  fr: 'Je ne dispose pas d’une réponse confirmée et à jour à cette question, et je ne veux pas vous fournir une information inexacte. Laissez-nous vos coordonnées préférées et un membre de notre équipe vous contactera dans les 24 heures.',
};

interface StoredAdminAuth {
  salt: string;
  hash: string;
}

interface SiteStore extends PublicSiteData {
  inquiries: ContactSubmission[];
  adminAuth: StoredAdminAuth | null;
}

function ensureStoreFile(): SiteStore {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const initial: SiteStore = {
      companySettings: DEFAULT_SITE_DATA.companySettings,
      services: DEFAULT_SITE_DATA.services,
      knowledgeBase: DEFAULT_SITE_DATA.knowledgeBase,
      faqs: DEFAULT_SITE_DATA.faqs,
      inquiries: [],
      adminAuth: null,
    };
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SiteStore>;
    return {
      companySettings: parsed.companySettings ?? DEFAULT_SITE_DATA.companySettings,
      services: Array.isArray(parsed.services) ? parsed.services : DEFAULT_SITE_DATA.services,
      knowledgeBase: Array.isArray(parsed.knowledgeBase)
        ? parsed.knowledgeBase
        : DEFAULT_SITE_DATA.knowledgeBase,
      faqs: Array.isArray(parsed.faqs) ? parsed.faqs : DEFAULT_SITE_DATA.faqs,
      inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
      adminAuth: parsed.adminAuth ?? null,
    };
  } catch {
    const fallback: SiteStore = {
      ...DEFAULT_SITE_DATA,
      inquiries: [],
      adminAuth: null,
    };
    fs.writeFileSync(STORE_PATH, JSON.stringify(fallback, null, 2), 'utf8');
    return fallback;
  }
}

function writeStoreFile(store: SiteStore): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tempPath = path.resolve(DATA_DIR, `site-store.${process.pid}.tmp`);
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tempPath, STORE_PATH);
}

function sanitizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidPhoneOrWhatsapp(value: string): boolean {
  const digits = value.replace(/[\s\-()+]/g, '');
  return digits.length >= 7 && digits.length <= 18 && /^\d+$/.test(digits);
}

// Simple in-memory rate limiter per IP
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(ip);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) {
    return false;
  }
  entry.count += 1;
  return true;
}

// Admin passcode & Bearer token helpers
function hashPasscode(passcode: string, salt?: string): StoredAdminAuth {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function verifyPasscode(passcode: string, auth: StoredAdminAuth): boolean {
  const candidate = crypto.scryptSync(passcode, auth.salt, 64);
  const expected = Buffer.from(auth.hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

function verifyEnvPasscode(passcode: string, envPasscode: string): boolean {
  const a = Buffer.from(passcode, 'utf8');
  const b = Buffer.from(envPasscode, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function issueAdminToken(): string {
  const exp = Date.now() + 1000 * 60 * 60 * 8; // 8 hours
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && Date.now() < parsed.exp;
  } catch {
    return false;
  }
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!verifyAdminToken(token)) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return;
  }
  next();
}

function getEmailProviderInfo(): { configured: boolean; provider: 'resend' | 'smtp' | 'none' } {
  if (process.env.RESEND_API_KEY?.trim()) {
    return { configured: true, provider: 'resend' };
  }
  if (
    process.env.SMTP_HOST?.trim() &&
    process.env.SMTP_USER?.trim() &&
    process.env.SMTP_PASS?.trim()
  ) {
    return { configured: true, provider: 'smtp' };
  }
  return { configured: false, provider: 'none' };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendViaResend(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
  const from = process.env.SMTP_FROM?.trim() || 'Al Sayem Website <onboarding@resend.dev>';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [params.to],
      subject: params.subject,
      html: params.html,
      text: params.text,
      ...(params.replyTo ? { reply_to: params.replyTo } : {}),
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Resend HTTP ${response.status}: ${body.slice(0, 200)}`);
  }
}

async function sendViaSmtp(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}): Promise<void> {
  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || '587');
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  const from = process.env.SMTP_FROM?.trim() || user;

  if (!host || !user || !pass) {
    throw new Error('SMTP credentials are not configured');
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
    ...(params.replyTo ? { replyTo: params.replyTo } : {}),
  });
}

async function deliverInquiryEmails(submission: ContactSubmission): Promise<EmailDeliveryResult> {
  const providerInfo = getEmailProviderInfo();
  if (!providerInfo.configured) {
    return {
      status: 'not_configured',
      provider: 'none',
      recipientNotified: false,
      clientReceiptSent: false,
      errorMessage: 'Transactional email provider (SMTP or RESEND_API_KEY) is not configured yet.',
    };
  }

  const sendFn = providerInfo.provider === 'resend' ? sendViaResend : sendViaSmtp;
  const sourceLabel =
    submission.source === 'timo_escalation'
      ? 'Timo Digital Assistant Escalation'
      : 'Website Consultation Form';

  const adminSubject = `[Al Sayem] New ${submission.source === 'timo_escalation' ? 'Timo Escalation' : 'Consultation Request'} — ${submission.name} (${submission.country})`;
  const adminText = [
    `New Inquiry — Al Sayem Financial & Tax Consulting`,
    `Source: ${sourceLabel}`,
    `Timestamp (UTC): ${submission.createdAt}`,
    `Language: ${submission.language.toUpperCase()}`,
    `Name: ${submission.name}`,
    `Country: ${submission.country}`,
    `Preferred Channel: ${submission.preferredChannel}`,
    `Contact Detail: ${submission.contactValue}`,
    `Privacy Policy Accepted: ${submission.privacyAccepted ? 'Yes' : 'No'}`,
    ``,
    `Details:`,
    submission.details,
  ].join('\n');

  const adminHtml = `
    <div style="font-family: Arial, sans-serif; color: #142B56; max-width: 600px;">
      <h2 style="margin-bottom: 8px;">New Inquiry — Al Sayem Financial &amp; Tax Consulting</h2>
      <p style="color: #475569; font-size: 13px;">Source: ${escapeHtml(sourceLabel)} · ${escapeHtml(submission.createdAt)} · Lang: ${escapeHtml(submission.language.toUpperCase())}</p>
      <hr style="border: 0; border-top: 1px solid #E2E8F0; margin: 16px 0;" />
      <p><strong>Name:</strong> ${escapeHtml(submission.name)}</p>
      <p><strong>Country:</strong> ${escapeHtml(submission.country)}</p>
      <p><strong>Preferred Channel:</strong> ${escapeHtml(submission.preferredChannel)}</p>
      <p><strong>Contact Detail:</strong> ${escapeHtml(submission.contactValue)}</p>
      <p><strong>Privacy Consent:</strong> Confirmed</p>
      <p><strong>Inquiry Details:</strong></p>
      <div style="background: #F4F7FA; padding: 12px; border-radius: 6px; white-space: pre-wrap;">${escapeHtml(submission.details)}</div>
    </div>
  `;

  try {
    await sendFn({
      to: RECIPIENT_EMAIL,
      subject: adminSubject,
      text: adminText,
      html: adminHtml,
      replyTo:
        submission.preferredChannel === 'email' && isValidEmail(submission.contactValue)
          ? submission.contactValue
          : undefined,
    });

    let clientReceiptSent = false;
    if (submission.preferredChannel === 'email' && isValidEmail(submission.contactValue)) {
      const receiptCopy: Record<Language, { subject: string; body: string }> = {
        ar: {
          subject: 'تأكيد استلام طلبكم — الصايم للاستشارات المالية والضريبية',
          body: `مرحبًا ${submission.name}،\n\nتم استلام طلب الاستشارة الخاص بكم بنجاح لدى فريق الصايم للاستشارات المالية والضريبية.\nالدولة: ${submission.country}\nيمكنكم أيضًا التواصل مباشرة عبر واتساب: https://wa.me/201203203463\n\nمع التحية،\nالصايم للاستشارات المالية والضريبية`,
        },
        en: {
          subject: 'Consultation Request Received — Al Sayem Financial & Tax Consulting',
          body: `Hello ${submission.name},\n\nWe confirm receipt of your consultation inquiry at Al Sayem Financial & Tax Consulting.\nCountry: ${submission.country}\nYou may also reach us directly on WhatsApp: https://wa.me/201203203463\n\nBest regards,\nAl Sayem Financial & Tax Consulting`,
        },
        fr: {
          subject: 'Accusé de réception — Al Sayem Conseil Financier et Fiscal',
          body: `Bonjour ${submission.name},\n\nNous confirmons la bonne réception de votre demande auprès d’Al Sayem Conseil Financier et Fiscal.\nPays : ${submission.country}\nVous pouvez également nous joindre sur WhatsApp : https://wa.me/201203203463\n\nCordialement,\nAl Sayem Conseil Financier et Fiscal`,
        },
      };
      const tpl = receiptCopy[submission.language];
      try {
        await sendFn({
          to: submission.contactValue,
          subject: tpl.subject,
          text: tpl.body,
          html: `<div style="font-family: Arial, sans-serif; white-space: pre-wrap; color: #142B56;">${escapeHtml(tpl.body)}</div>`,
        });
        clientReceiptSent = true;
      } catch {
        clientReceiptSent = false;
      }
    }

    return {
      status: 'sent',
      provider: providerInfo.provider,
      recipientNotified: true,
      clientReceiptSent,
    };
  } catch (err) {
    return {
      status: 'failed',
      provider: providerInfo.provider,
      recipientNotified: false,
      clientReceiptSent: false,
      errorMessage: err instanceof Error ? err.message : 'Email delivery error',
    };
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const emailInfo = getEmailProviderInfo();
    res.json({
      ok: true,
      emailConfigured: emailInfo.configured,
      emailProvider: emailInfo.provider,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      recipientEmail: RECIPIENT_EMAIL,
    });
  });

  app.get('/api/site-data', (_req, res) => {
    const store = ensureStoreFile();
    const publicPayload: PublicSiteData = {
      companySettings: store.companySettings,
      services: store.services,
      knowledgeBase: store.knowledgeBase,
      faqs: store.faqs,
    };
    res.json(publicPayload);
  });

  app.post('/api/contact', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`contact:${ip}`, 10, 15 * 60 * 1000)) {
      res.status(429).json({
        ok: false,
        error: 'Too many requests. Please wait a few minutes or contact us on WhatsApp.',
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    // Honeypot anti-spam field
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      res.status(400).json({ ok: false, error: 'Invalid submission.' });
      return;
    }

    const name = cleanString(body.name, 120);
    const country = cleanString(body.country, 100);
    const preferredChannel = body.preferredChannel as PreferredChannel;
    const contactValue = cleanString(body.contactValue, 160);
    const details = cleanString(body.details, 2500);
    const source =
      body.source === 'timo_escalation' ? 'timo_escalation' : 'contact_form';
    const language: Language =
      body.language === 'en' || body.language === 'fr' ? body.language : 'ar';
    const privacyAccepted = body.privacyAccepted === true;

    if (!name || name.length < 2) {
      res.status(400).json({ ok: false, error: 'Name is required.' });
      return;
    }
    if (!country || country.length < 2) {
      res.status(400).json({ ok: false, error: 'Country is required.' });
      return;
    }
    if (!['whatsapp', 'phone', 'email'].includes(preferredChannel)) {
      res.status(400).json({ ok: false, error: 'Invalid contact channel.' });
      return;
    }
    if (preferredChannel === 'email' && !isValidEmail(contactValue)) {
      res.status(400).json({ ok: false, error: 'Valid email address is required.' });
      return;
    }
    if (
      (preferredChannel === 'whatsapp' || preferredChannel === 'phone') &&
      !isValidPhoneOrWhatsapp(contactValue)
    ) {
      res.status(400).json({ ok: false, error: 'Valid phone or WhatsApp number is required.' });
      return;
    }
    if (!details || details.length < 5) {
      res.status(400).json({ ok: false, error: 'Inquiry details are required.' });
      return;
    }
    if (!privacyAccepted) {
      res.status(400).json({ ok: false, error: 'Privacy consent is required.' });
      return;
    }

    const store = ensureStoreFile();
    const submission: ContactSubmission = {
      id: `inq_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      name,
      country,
      preferredChannel,
      contactValue,
      details,
      source,
      language,
      privacyAccepted: true,
      createdAt: new Date().toISOString(),
      emailDelivery: {
        status: 'not_configured',
        provider: 'none',
        recipientNotified: false,
        clientReceiptSent: false,
      },
    };

    const emailDelivery = await deliverInquiryEmails(submission);
    submission.emailDelivery = emailDelivery;

    store.inquiries.unshift(submission);
    if (store.inquiries.length > 500) {
      store.inquiries = store.inquiries.slice(0, 500);
    }
    writeStoreFile(store);

    res.status(200).json({
      ok: emailDelivery.status === 'sent',
      saved: true,
      emailSent: emailDelivery.status === 'sent',
      emailStatus: emailDelivery.status,
      clientReceiptSent: emailDelivery.clientReceiptSent,
      errorMessage: emailDelivery.errorMessage,
    });
  });

  app.post('/api/timo', async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`timo:${ip}`, 30, 10 * 60 * 1000)) {
      res.status(429).json({
        error: 'Rate limit exceeded. Please try again shortly or reach us on WhatsApp.',
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const message = cleanString(body.message, 1500);
    const language: Language =
      body.language === 'en' || body.language === 'fr' ? body.language : 'ar';
    const countryContext = cleanString(body.countryContext, 80);
    const fiscalPeriodContext = cleanString(body.fiscalPeriodContext, 80);
    const historyRaw = Array.isArray(body.history) ? body.history.slice(-8) : [];

    if (!message) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    const store = ensureStoreFile();
    const approvedKb = store.knowledgeBase.filter((item) => item.status === 'approved');
    const pendingCountries = store.knowledgeBase
      .filter((item) => item.status !== 'approved')
      .map((item) => `${item.countryName[language]} (${item.topicLabel[language]})`);

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      res.status(200).json({
        reply: TIMO_ESCALATION_TEXT[language],
        needsEscalation: true,
        citations: [],
        isGeneralGuidanceNotice: false,
      });
      return;
    }

    const kbContext = approvedKb.map((entry) => ({
      id: entry.id,
      country: entry.countryName[language],
      countryCode: entry.countryCode,
      topic: entry.topicLabel[language],
      effectivePeriod: entry.effectivePeriod[language],
      summary: entry.summary[language],
      officialSourceName: entry.officialSourceName[language],
      officialSourceUrl: entry.officialSourceUrl,
      lastReviewedDate: entry.lastReviewedDate,
      reviewer: entry.reviewer[language],
    }));

    const servicesContext = store.services
      .filter((s) => s.enabled)
      .map((s) => ({
        order: s.order,
        title: s.title[language],
        summary: s.summary[language],
        confirmationStatus: s.confirmationStatus,
        note: s.editableNote[language],
      }));

    const faqContext = store.faqs.map((f) => ({
      question: f.question[language],
      answer: f.answer[language],
    }));

    const conversationSummary = historyRaw
      .map((item) => {
        if (typeof item === 'object' && item !== null) {
          const r = (item as { role?: string }).role === 'assistant' ? 'Timo' : 'Visitor';
          const t = cleanString((item as { text?: unknown }).text, 500);
          return t ? `${r}: ${t}` : '';
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');

    const systemInstruction = `
You are "Timo" (تيمو), the digital assistant for "${store.companySettings.brandName[language]}".
You MUST respond ONLY in language code "${language}" (${language === 'ar' ? 'Arabic' : language === 'fr' ? 'French' : 'English'}).

STRICT GROUNDING & SAFETY RULES (NON-NEGOTIABLE):
1. Answer ONLY using the Approved Site Content, Approved Services, FAQs, and Approved Knowledge Base entries provided below.
2. NEVER invent company founding dates, years of experience, client outcomes, prices, licenses, tax rates, tax deadlines, or statutory rules from memory.
3. BEFORE answering any tax or accounting question, verify whether the visitor has specified BOTH the Country and (when relevant to rates, filings, or standards) the Fiscal Year / Period.
   - Selected Country context from UI: "${countryContext || 'NOT SPECIFIED'}"
   - Selected Fiscal Period context from UI: "${fiscalPeriodContext || 'NOT SPECIFIED'}"
   - If the question is tax/accounting-related and the country is NOT clear from the context or conversation, ask the visitor to specify the country (and fiscal year/period) FIRST. Do NOT generalize rules from one country to another. Set needsEscalation = false when asking for clarification.
4. For any tax/accounting answer drawn from an Approved Knowledge Base entry:
   - Clearly distinguish general information from tailored professional consultation, and explicitly state that your reply does not replace a licensed specialist.
   - Populate "citations" with the exact country, effectivePeriod, lastReviewedDate, officialSourceName, and officialSourceUrl from that approved entry.
   - Set isGeneralGuidanceNotice = true.
5. If the visitor asks a specific tax/accounting question (about rates, deadlines, exemptions, specific rules, or countries in the pending list or missing from approved KB) that is NOT answered with certainty by the Approved Knowledge Base entries below:
   - DO NOT GUESS. DO NOT USE EXTERNAL MEMORY.
   - Set "needsEscalation": true
   - Set "reply" to this EXACT string (verbatim):
     ${TIMO_ESCALATION_TEXT[language]}
   - Set "citations": []
6. Never ask for passwords, card numbers, bank account numbers, or confidential financial credentials. Never expose data about other visitors.
7. For services marked "pending_confirmation", state clearly that availability and local licensing are subject to management confirmation.

APPROVED COMPANY DETAILS:
- Brand: ${store.companySettings.brandName[language]}
- Tagline: ${store.companySettings.tagline[language]}
- WhatsApp: ${store.companySettings.whatsappUrl} (${store.companySettings.whatsappDisplay})
- Contact Email: ${store.companySettings.contactEmail}
- Operational Response Target: ${store.companySettings.responseSla[language]}
- License Info: ${store.companySettings.licensePlaceholder[language]}

APPROVED SERVICES:
${JSON.stringify(servicesContext, null, 2)}

APPROVED FAQS:
${JSON.stringify(faqContext, null, 2)}

APPROVED KNOWLEDGE BASE ENTRIES (ONLY SOURCE FOR TAX/ACCOUNTING ANSWERS):
${JSON.stringify(kbContext, null, 2)}

TOPICS STILL PENDING SPECIALIST REVIEW (DO NOT ANSWER DEFINITIVELY — ESCALATE):
${JSON.stringify(pendingCountries, null, 2)}
`;

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const promptContents = conversationSummary
        ? `Previous turns:\n${conversationSummary}\n\nLatest visitor message: ${message}`
        : message;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: promptContents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: {
                type: Type.STRING,
                description: 'Response text in the exact requested UI language.',
              },
              needsEscalation: {
                type: Type.BOOLEAN,
                description: 'True only when Timo lacks confirmed up-to-date approved KB/site data to answer reliably.',
              },
              isGeneralGuidanceNotice: {
                type: Type.BOOLEAN,
                description: 'True when giving general tax/accounting/advisory guidance.',
              },
              citations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    country: { type: Type.STRING },
                    period: { type: Type.STRING },
                    lastReviewed: { type: Type.STRING },
                    sourceName: { type: Type.STRING },
                    sourceUrl: { type: Type.STRING },
                  },
                },
              },
            },
            required: ['reply', 'needsEscalation', 'isGeneralGuidanceNotice', 'citations'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      const parsed = JSON.parse(rawText) as {
        reply?: string;
        needsEscalation?: boolean;
        isGeneralGuidanceNotice?: boolean;
        citations?: {
          country?: string;
          period?: string;
          lastReviewed?: string;
          sourceName?: string;
          sourceUrl?: string;
        }[];
      };

      const needsEscalation = parsed.needsEscalation === true;
      const finalReply = needsEscalation
        ? TIMO_ESCALATION_TEXT[language]
        : cleanString(parsed.reply, 3000) || TIMO_ESCALATION_TEXT[language];

      const safeCitations = Array.isArray(parsed.citations)
        ? parsed.citations
            .map((c) => ({
              country: cleanString(c.country, 80),
              period: cleanString(c.period, 160),
              lastReviewed: cleanString(c.lastReviewed, 40),
              sourceName: cleanString(c.sourceName, 140),
              sourceUrl: sanitizeUrl(cleanString(c.sourceUrl, 300)),
            }))
            .filter((c) => c.sourceName && c.sourceUrl)
        : [];

      res.json({
        reply: finalReply,
        needsEscalation,
        isGeneralGuidanceNotice: Boolean(parsed.isGeneralGuidanceNotice),
        citations: safeCitations,
      });
    } catch (err) {
      console.error('Timo Gemini error:', err);
      res.status(502).json({
        error: 'Assistant service encountered an upstream error.',
        needsEscalation: true,
        reply: TIMO_ESCALATION_TEXT[language],
        citations: [],
      });
    }
  });

  // Admin / Specialist Review Workspace Auth & Endpoints
  app.get('/api/admin/status', (_req, res) => {
    const store = ensureStoreFile();
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    res.json({
      hasEnvPasscode,
      initialized: hasEnvPasscode || Boolean(store.adminAuth),
    });
  });

  app.post('/api/admin/bootstrap', (req, res) => {
    const store = ensureStoreFile();
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    if (hasEnvPasscode || store.adminAuth) {
      res.status(409).json({ error: 'Admin passcode is already configured.' });
      return;
    }
    const passcode = cleanString((req.body as Record<string, unknown>).passcode, 128);
    if (passcode.length < 6) {
      res.status(400).json({ error: 'Passcode must be at least 6 characters.' });
      return;
    }
    store.adminAuth = hashPasscode(passcode);
    writeStoreFile(store);
    res.json({ token: issueAdminToken() });
  });

  app.post('/api/admin/login', (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(`admin-login:${ip}`, 12, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many login attempts.' });
      return;
    }
    const passcode = cleanString((req.body as Record<string, unknown>).passcode, 128);
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    const store = ensureStoreFile();

    if (envPasscode) {
      if (!verifyEnvPasscode(passcode, envPasscode)) {
        res.status(401).json({ error: 'Invalid passcode.' });
        return;
      }
      res.json({ token: issueAdminToken() });
      return;
    }

    if (!store.adminAuth || !verifyPasscode(passcode, store.adminAuth)) {
      res.status(401).json({ error: 'Invalid passcode.' });
      return;
    }
    res.json({ token: issueAdminToken() });
  });

  app.put('/api/admin/settings', requireAdmin, (req, res) => {
    const store = ensureStoreFile();
    const body = req.body as {
      companySettings?: CompanySettings;
      services?: ServiceItem[];
    };
    if (body.companySettings) {
      store.companySettings = body.companySettings;
    }
    if (Array.isArray(body.services)) {
      store.services = body.services;
    }
    writeStoreFile(store);
    res.json({
      ok: true,
      companySettings: store.companySettings,
      services: store.services,
    });
  });

  app.post('/api/admin/kb', requireAdmin, (req, res) => {
    const store = ensureStoreFile();
    const entry = req.body as KnowledgeBaseEntry;
    const safeUrl = sanitizeUrl(entry.officialSourceUrl || '');
    if (!safeUrl || !entry.countryCode) {
      res.status(400).json({ error: 'Valid countryCode and https/http officialSourceUrl are required.' });
      return;
    }
    const created: KnowledgeBaseEntry = {
      ...entry,
      id: `kb_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      officialSourceUrl: safeUrl,
    };
    store.knowledgeBase.unshift(created);
    writeStoreFile(store);
    res.status(201).json(created);
  });

  app.put('/api/admin/kb/:id', requireAdmin, (req, res) => {
    const store = ensureStoreFile();
    const id = req.params.id;
    const idx = store.knowledgeBase.findIndex((item) => item.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Knowledge base entry not found.' });
      return;
    }
    const patch = req.body as Partial<KnowledgeBaseEntry>;
    const updated: KnowledgeBaseEntry = {
      ...store.knowledgeBase[idx],
      ...patch,
      id,
      officialSourceUrl:
        patch.officialSourceUrl !== undefined
          ? sanitizeUrl(patch.officialSourceUrl) || store.knowledgeBase[idx].officialSourceUrl
          : store.knowledgeBase[idx].officialSourceUrl,
    };
    store.knowledgeBase[idx] = updated;
    writeStoreFile(store);
    res.json(updated);
  });

  app.delete('/api/admin/kb/:id', requireAdmin, (req, res) => {
    const store = ensureStoreFile();
    const id = req.params.id;
    const before = store.knowledgeBase.length;
    store.knowledgeBase = store.knowledgeBase.filter((item) => item.id !== id);
    if (store.knowledgeBase.length === before) {
      res.status(404).json({ error: 'Entry not found.' });
      return;
    }
    writeStoreFile(store);
    res.json({ ok: true });
  });

  app.get('/api/admin/inquiries', requireAdmin, (_req, res) => {
    const store = ensureStoreFile();
    res.json({ inquiries: store.inquiries });
  });

  app.post('/api/admin/test-email', requireAdmin, async (_req, res) => {
    const providerInfo = getEmailProviderInfo();
    if (!providerInfo.configured) {
      res.status(400).json({
        ok: false,
        provider: 'none',
        error:
          'Email provider is not configured. Add RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS in server secrets.',
      });
      return;
    }
    const sendFn = providerInfo.provider === 'resend' ? sendViaResend : sendViaSmtp;
    try {
      await sendFn({
        to: RECIPIENT_EMAIL,
        subject: '[Al Sayem] Transactional Email Test Verification',
        text: `This is a verified test email from Al Sayem Financial & Tax Consulting at ${new Date().toISOString()}.`,
        html: `<p>This is a verified test email from <strong>Al Sayem Financial &amp; Tax Consulting</strong> at ${escapeHtml(new Date().toISOString())}.</p>`,
      });
      res.json({ ok: true, provider: providerInfo.provider, recipient: RECIPIENT_EMAIL });
    } catch (err) {
      res.status(502).json({
        ok: false,
        provider: providerInfo.provider,
        error: err instanceof Error ? err.message : 'Test email failed',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Al Sayem server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
