/**
 * The three messages staff can send a customer from the portal. Each is an approved WhatsApp *marketing* template with
 * two variables: {{1}} the customer's first name, {{2}} the link. Keeping the link in a variable means the group invite
 * or review link can change without sending the template back to Meta for review.
 *
 * Template text to submit in WhatsApp Manager (Category: Marketing, Language: English):
 *
 *   drip_app_download  Hi {{1}}, thanks for joining Drip Emporium. Order faster and track your pairs in our app: {{2}} See you in the app!
 *   drip_join_group    Hi {{1}}, join the Drip Emporium WhatsApp group for new arrivals and offers before anyone else: {{2}} See you there!
 *   drip_rate_us       Hi {{1}}, enjoying your Drip Emporium shoes? A quick rating on Google helps other shoppers find us: {{2}} Thank you!
 *
 * (A variable cannot be the first or last thing in a template body, hence the closing sentence.)
 *
 * Three more are fixed text with no variables: the link or number is written into the template itself, so nothing is
 * filled in and the customer's name is not used.
 *
 *   google_review  Thank you for shopping with Drip Emporium ... leave us a rating and review on Google Maps ... (link in the text)
 *   shoe_variety   We have a wide range of shoes including sneakers, casuals, officials, ladies and kids' shoes ... dripemporium.store
 *   shop_location  At Drip Emporium we bring you quality affordable shoes ... Dubai Merchants Mall shop F53, along Ronald Ngala Street ...
 *
 * Offer messages take the first name only ({{1}}) and are tied to a voucher: they can be sent only while that voucher is live.
 *
 *   drip_jamhuri_offer  Hi {{1}}, happy Jamhuri Day from Drip Emporium! 🇰🇪 Get KES 500 off your order with code JAMHURI500 until
 *                       midnight on Monday 14 December. Shop at https://dripemporium.store or show the code in our shop. Reply STOP to opt out.
 *   drip_christmas_offer Hi {{1}}, merry Christmas from Drip Emporium! 🎄 Get KES 300 off every order with code XMAS300 until the end of
 *                       31 December. Shop at https://dripemporium.store or show the code in our shop. Reply STOP to opt out.
 *
 * Seasonal greetings take the first name only ({{1}}) and name no voucher, so they can be sent any day in the send window:
 *
 *   drip_new_year_2027  Hi {{1}}, Happy New Year from all of us at Drip Emporium! 🎉 / Thank you for shopping with us in 2026. You made
 *                       our year. We're stocking up on fresh sneakers and streetwear for 2027, and you'll be the first to know when they
 *                       land. / Shop anytime at dripemporium.store or just reply here and we'll help you pick your next pair.
 */
export type OutreachKind = 'APP' | 'GROUP' | 'REVIEW' | 'GOOGLE_REVIEW' | 'SHOE_RANGE' | 'LOCATION' | 'JAMHURI' | 'CHRISTMAS' | 'NEW_YEAR';

export const OUTREACH_KINDS: OutreachKind[] = ['APP', 'GROUP', 'REVIEW', 'GOOGLE_REVIEW', 'SHOE_RANGE', 'LOCATION', 'JAMHURI', 'CHRISTMAS', 'NEW_YEAR'];

/** Templates with one variable, the first name, and no link. */
export const NAME_ONLY_KINDS: OutreachKind[] = ['JAMHURI', 'CHRISTMAS', 'NEW_YEAR'];

/** Offer messages: each names a voucher code, and is sent only while that voucher is live (active, started, not ended). */
export const OFFER_VOUCHER: Partial<Record<OutreachKind, string>> = { JAMHURI: 'JAMHURI500', CHRISTMAS: 'XMAS300' };

/**
 * Marketing broadcasts: offers and seasonal greetings. These go out only in the 08:00-20:00 Nairobi window, count against the
 * daily cap, and are never sent to trade (reseller/wholesale) customers. An offer also needs its voucher live.
 */
export const CAMPAIGN_KINDS: OutreachKind[] = ['JAMHURI', 'CHRISTMAS', 'NEW_YEAR'];
export const isCampaign = (kind: OutreachKind): boolean => CAMPAIGN_KINDS.includes(kind);

/** The template's variables for one person: none, the first name, or the first name and the link. */
export const templateParams = (kind: OutreachKind, firstName: string | null | undefined, link: string | null): string[] => {
  if (FIXED_TEXT_KINDS.includes(kind)) return [];
  if (NAME_ONLY_KINDS.includes(kind)) return [greetingName(firstName)];
  return [greetingName(firstName), link as string];
};

/** Templates whose text is complete as approved: they take no name and no link, so none is looked up or sent. */
export const FIXED_TEXT_KINDS: OutreachKind[] = ['GOOGLE_REVIEW', 'SHOE_RANGE', 'LOCATION'];
export const hasVariables = (kind: OutreachKind): boolean => !FIXED_TEXT_KINDS.includes(kind);
/** True for messages that carry a link from the site content (and so cannot be sent until it is set). */
export const needsLink = (kind: OutreachKind): boolean => hasVariables(kind) && !NAME_ONLY_KINDS.includes(kind);

export const KIND_LABELS: Record<OutreachKind, string> = {
  APP: 'Download the app',
  GROUP: 'Join the WhatsApp group',
  REVIEW: 'Rate us on Google',
  GOOGLE_REVIEW: 'Rate us on Google (full message)',
  SHOE_RANGE: 'Our range of shoes',
  LOCATION: 'Where to find us',
  JAMHURI: 'Jamhuri Day offer: KES 500 off with JAMHURI500',
  CHRISTMAS: 'Christmas offer: KES 300 off every order with XMAS300',
  NEW_YEAR: 'Happy New Year 2027 greeting',
};

export const DEFAULT_APP_URL = 'https://play.google.com/store/apps/details?id=com.dripemporium.app';

export const isKind = (value: unknown): value is OutreachKind => OUTREACH_KINDS.includes(value as OutreachKind);

export const templateFor = (kind: OutreachKind): string =>
  ({
    APP: process.env.WHATSAPP_TEMPLATE_APP || 'drip_app_download',
    GROUP: process.env.WHATSAPP_TEMPLATE_GROUP || 'drip_join_group',
    REVIEW: process.env.WHATSAPP_TEMPLATE_REVIEW || 'drip_rate_us',
    GOOGLE_REVIEW: process.env.WHATSAPP_TEMPLATE_GOOGLE_REVIEW || 'google_review',
    SHOE_RANGE: process.env.WHATSAPP_TEMPLATE_SHOE_RANGE || 'shoe_variety',
    LOCATION: process.env.WHATSAPP_TEMPLATE_LOCATION || 'shop_location',
    JAMHURI: process.env.WHATSAPP_TEMPLATE_JAMHURI || 'drip_jamhuri_offer',
    CHRISTMAS: process.env.WHATSAPP_TEMPLATE_CHRISTMAS || 'drip_christmas_offer',
    NEW_YEAR: process.env.WHATSAPP_TEMPLATE_NEW_YEAR || 'drip_new_year_2027',
  })[kind];

/** Only web links are sent: whatever is stored in the site content is used in a message to a customer. */
export const safeUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
};

/** First name for "Hi {{1}}", or "there" when it is missing or is really a phone number or an email. */
export const greetingName = (firstName: string | null | undefined): string => {
  const word = (firstName ?? '').trim().split(/\s+/)[0] ?? '';
  if (!word || /\d/.test(word) || word.includes('@')) return 'there';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
};
