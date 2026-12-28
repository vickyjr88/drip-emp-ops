"use client";

/**
 * Cart and checkout on one page.
 *
 * A separate checkout step exists to stop people changing their mind, which is
 * not a problem worth solving for a shop this size. Everything a buyer needs
 * to decide — what is in the basket, what delivery costs, what they will pay —
 * is visible while they fill the form.
 *
 * The account password is one optional field rather than a step in front of
 * the purchase. Requiring signup to buy is the most reliable way to lose a
 * sale.
 *
 * So is requiring an email. Many shoppers here do not use one, so a phone number
 * is enough to order: the email is optional, and is asked for only when it earns
 * something (the receipt, or an account, which signs in by it).
 */

import Link from 'next/link';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { EliteLayout } from '../components/elite-layout';
import { PasswordInput } from '../components/password-input';
import { PhoneInput } from '../components/phone-input';
import { useCart } from '../lib/cart';
import { useCustomerAuth } from '../lib/customer-auth';
import { fetchProduct, formatKes } from '../lib/shop';
import { useEnquiryContact } from '../lib/use-enquiry-contact';
import { Voucher, checkVoucher, fetchCurrentVoucher } from '../lib/voucher';
import '../components/voucher.css';
import { readCapturedAttribution } from '../lib/use-capture-referral';
import { getSessionId, recordEvent } from '../lib/first-party';
import { trackInitiateCheckout as trackMetaCheckout } from '../lib/meta-pixel';
import { trackInitiateCheckout as trackTikTokCheckout } from '../lib/tiktok-pixel';
import { gaClientId, trackGa4BeginCheckout } from '../lib/ga';
import { newOrderCode, orderCodeLine } from '../lib/whatsapp-order';

const API = (process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3100').replace(/\/$/, '');
/**
 * Delivery is not charged here. It is arranged after the order is placed and
 * billed separately, because the price depends on where the parcel is going.
 * The backend fixes this at zero too -- it recomputes rather than trusting the
 * browser, so this constant is only what the summary shows.
 */
const DELIVERY_FEE = 0;

export function CartClient() {
  const cart = useCart();
  const enquiry = useEnquiryContact();
  const auth = useCustomerAuth();

  const [online, setOnline] = useState<boolean | null>(null);
  const [deliver, setDeliver] = useState(false);
  const [wantAccount, setWantAccount] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    firstName: '', lastName: '', email: '', phone: '', shippingAddress: '', password: '',
  });
  const formRef = useRef<HTMLFormElement>(null);

  // A voucher code: what it is worth comes from the server, and placing the order checks it again.
  const [voucher, setVoucher] = useState<Voucher | null>(null);
  const [voucherInput, setVoucherInput] = useState('');
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [checkingVoucher, setCheckingVoucher] = useState(false);
  const [running, setRunning] = useState<Voucher | null>(null);
  // The order code for the WhatsApp message (lib/whatsapp-order.ts); made after the first render so the server's and browser's agree.
  const [orderCode, setOrderCode] = useState<string | null>(null);
  useEffect(() => { setOrderCode(newOrderCode()); }, []);

  useEffect(() => { void fetchCurrentVoucher().then(setRunning); }, []);

  async function applyCode(code: string) {
    if (!code.trim()) return;
    setCheckingVoucher(true);
    setVoucherError(null);
    try {
      setVoucher(await checkVoucher(code, auth.token));
      setVoucherInput('');
    } catch (caught) {
      setVoucher(null);
      setVoucherError(caught instanceof Error ? caught.message : 'Could not check that code.');
    } finally {
      setCheckingVoucher(false);
    }
  }

  // Signing in can change the answer (trade accounts cannot use a code), so ask again.
  useEffect(() => {
    if (voucher && auth.token) void applyCode(voucher.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.token]);

  // Prefills from the signed-in customer so a returning buyer does not retype
  // what we already hold. Only fills blanks, so anything typed already wins.
  useEffect(() => {
    if (!auth.customer) return;
    setForm((prev) => ({
      ...prev,
      firstName: prev.firstName || auth.customer!.firstName,
      lastName: prev.lastName || auth.customer!.lastName,
      email: prev.email || auth.customer!.email,
      phone: prev.phone || auth.customer!.phone,
    }));
  }, [auth.customer]);

  useEffect(() => {
    let cancelled = false;
    void fetch(`${API}/checkout/config`, { cache: 'no-store' })
      .then((response) => response.json())
      .then((data) => { if (!cancelled) setOnline(Boolean(data?.online)); })
      .catch(() => { if (!cancelled) setOnline(false); });
    return () => { cancelled = true; };
  }, []);

  /**
   * A logged-in reseller/wholesale customer's real tier price for what is
   * currently in the cart, keyed by variant id -- overlaid on the display
   * only. `useCart()`'s stored `priceKes` and localStorage contents are never
   * touched here, so a guest cart round-trips exactly as before this existed,
   * and signing out reverts the display correctly (the map just goes empty).
   *
   * Re-fetched per distinct product slug in the cart, via the same tier-aware
   * `/shop/products/:slug` endpoint the product page uses -- there is no
   * separate "price these variant ids" lookup, and this reuses what already
   * exists rather than adding one for a display-only concern.
   */
  const [tierPrices, setTierPrices] = useState<Map<string, number>>(new Map());
  const slugs = useMemo(
    () => Array.from(new Set(cart.lines.map((line) => line.productSlug))),
    [cart.lines],
  );
  useEffect(() => {
    if (!auth.ready || !auth.token || slugs.length === 0) {
      setTierPrices(new Map());
      return;
    }
    let cancelled = false;
    void Promise.all(slugs.map((slug) => fetchProduct(slug, auth.token))).then((products) => {
      if (cancelled) return;
      const next = new Map<string, number>();
      for (const product of products) {
        if (!product) continue;
        for (const variant of product.variants) {
          if (variant.retailPriceKes != null) next.set(variant.id, variant.priceKes);
        }
      }
      setTierPrices(next);
    });
    return () => { cancelled = true; };
  }, [auth.ready, auth.token, slugs]);

  /** The price actually charged for a line: the reseller/wholesale tier
   *  price when one was resolved for it, otherwise the price the cart
   *  already has (retail, or whatever it was added at). A custom-size line
   *  has no variantId to look a tier price up by, so it always falls
   *  through to whatever was shown when it was added -- itself only ever a
   *  placeholder, since there is no real price to quote until the shop
   *  confirms the size is available at all. */
  function displayPrice(variantId: string | null, fallback: number) {
    return (variantId ? tierPrices.get(variantId) : undefined) ?? fallback;
  }

  const shipping = DELIVERY_FEE;
  // Only the payable lines count toward what checkout will actually charge
  // -- a custom-size line rides along in the cart for the WhatsApp order,
  // but has nothing behind it to bill online.
  const subtotal = cart.payableLines.reduce(
    (sum, line) => sum + displayPrice(line.designToken ? null : line.variantId, line.priceKes) * line.quantity,
    0,
  );
  const voucherOff = voucher ? Math.min(voucher.amountKes, subtotal) : 0;
  const total = subtotal - voucherOff + shipping;

  // Opening the cart is the step between "added" and "pressed Pay": recording it shows whether carts are never opened or opened and left,
  // and tells the ad platforms a shopper reached checkout. Once per visit to this page, and only for a cart with something in it.
  const cartViewed = useRef(false);
  useEffect(() => {
    if (!cart.ready || cart.lines.length === 0 || cartViewed.current) return;
    cartViewed.current = true;
    recordEvent('VIEW_CART');
    trackMetaCheckout({ value: subtotal, numItems: cart.count });
    trackTikTokCheckout({ value: subtotal, numItems: cart.count });
    trackGa4BeginCheckout(cart.lines, subtotal);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.ready, cart.lines.length]);

  /**
   * Marks this basket as a possible abandoned-cart lead once there is a way to
   * reach whoever is filling it in. Debounced so every keystroke in the form
   * does not fire a request, and skipped entirely while an order is actually
   * being placed -- a cart that is about to become a real sale is not an
   * abandoned one.
   */
  useEffect(() => {
    if (!cart.ready || submitting) return;
    if (cart.lines.length === 0) return;
    const hasContact = Boolean(form.phone.trim() || form.email.trim());
    if (!hasContact) return;

    const timer = window.setTimeout(() => {
      void fetch(`${API}/cart-leads/abandoned-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'ABANDONED_CART',
          sessionId: getSessionId() ?? undefined,
          lines: cart.lines.map((line) => ({
            variantId: line.variantId,
            sku: line.sku,
            name: line.name,
            size: line.size,
            quantity: line.quantity,
            priceKes: line.priceKes,
          })),
          customerName: `${form.firstName} ${form.lastName}`.trim() || undefined,
          customerPhone: form.phone.trim() || undefined,
          customerEmail: form.email.trim() || undefined,
          shippingAddress: deliver ? form.shippingAddress.trim() || undefined : undefined,
          shipping,
        }),
      }).catch(() => {
        // Best-effort: a shopper's checkout must never depend on this.
      });
    }, 2000);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.ready, cart.lines, form.firstName, form.lastName, form.email, form.phone, form.shippingAddress, deliver, submitting]);

  /**
   * The order as a message someone can read on a phone.
   *
   * Carries everything the form collected -- who, how to reach them, and where
   * it is going -- so the shop is not left asking for details the buyer has
   * already typed. The password is deliberately never included: it is a
   * credential, and WhatsApp messages get forwarded and backed up.
   */
  function buildWhatsappMessage() {
    const lines = ['Hello Drip Emporium, I would like to order:'];
    for (const line of cart.lines) {
      if (line.isCustomSize) {
        lines.push(`- ${line.quantity} x ${line.name} (size ${line.size} -- not listed, please confirm availability/price)`);
        continue;
      }
      const price = displayPrice(line.designToken ? null : line.variantId, line.priceKes);
      lines.push(`- ${line.quantity} x ${line.name}${line.size ? ` (${line.size})` : ''} - ${formatKes(price * line.quantity)}`);
      if (line.designToken) {
        // So the shop sees exactly what to print, and can open the design itself.
        if (line.designSummary) lines.push(`  Print: ${line.designSummary}`);
        lines.push(`  Design: ${window.location.origin}/design/${line.designToken}`);
      }
    }
    lines.push('');
    lines.push(`Subtotal: ${formatKes(subtotal)}`);
    if (voucher && voucherOff > 0) lines.push(`Voucher code: ${voucher.code} (-${formatKes(voucherOff)})`);
    lines.push(`Delivery: ${deliver ? 'To arrange (billed separately)' : 'Collection at shop'}`);
    lines.push(`Total: ${formatKes(total)}`);
    // For the shop to type in when recording the sale (it also comes over with the WhatsApp lead); ties the sale to this visit in GA.
    if (orderCode) lines.push(orderCodeLine(orderCode));
    lines.push('');

    const name = `${form.firstName} ${form.lastName}`.trim();
    if (name) lines.push(`Name: ${name}`);
    if (form.email.trim()) lines.push(`Email: ${form.email.trim()}`);
    if (form.phone.trim()) lines.push(`Phone: ${form.phone.trim()}`);
    if (deliver && form.shippingAddress.trim()) {
      lines.push(`Deliver to: ${form.shippingAddress.trim()}`);
    }
    if (wantAccount) lines.push('Please set up my account for order tracking.');

    return lines.join('\n');
  }

  /** The cart's lines in the shape the backend keeps a lead snapshot in. */
  function leadLines() {
    return cart.lines.map((line) => ({
      variantId: line.variantId ?? undefined,
      sku: line.sku || undefined,
      name: line.name,
      size: line.size,
      quantity: line.quantity,
      priceKes: line.priceKes,
      isCustomSize: line.isCustomSize || undefined,
    }));
  }

  /**
   * Persists the cart the moment a shopper chooses WhatsApp, so the order is
   * on record even if they never actually send the message that follows.
   * Fire-and-forget: a shopper's WhatsApp app opening must never wait on, or
   * be blocked by, this request.
   */
  function recordWhatsappLead() {
    const attribution = readCapturedAttribution();
    void fetch(`${API}/cart-leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'WHATSAPP_ORDER',
        sessionId: getSessionId() ?? undefined,
        lines: leadLines(),
        customerName: `${form.firstName} ${form.lastName}`.trim() || undefined,
        customerPhone: form.phone.trim() || undefined,
        customerEmail: form.email.trim() || undefined,
        shippingAddress: deliver ? form.shippingAddress.trim() || undefined : undefined,
        shipping,
        message: buildWhatsappMessage(),
        referralCode: attribution?.type === 'reseller' ? attribution.code : undefined,
        campaignCode: attribution?.type === 'campaign' ? attribution.code : undefined,
      }),
    }).catch(() => {
      // Best-effort: the shopper's own WhatsApp order still goes out even if
      // recording it here fails.
    });
  }

  /**
   * The WhatsApp route, which now does the same work as the card route minus
   * the payment.
   *
   * It used to be a bare link carrying only the item names, so a buyer who had
   * filled in the whole form still arrived in the chat as a stranger and had
   * to repeat themselves. Now it validates the same fields, creates the
   * account if one was asked for, and hands over the full order.
   */
  async function onWhatsapp() {
    setError(null);

    // Uses the form's own validity so the required-field messages are the
    // browser's, in the same place, as for the card path.
    if (formRef.current && !formRef.current.reportValidity()) return;

    setSubmitting(true);
    try {
      if (wantAccount && form.password) {
        const response = await fetch(`${API}/checkout/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            firstName: form.firstName,
            lastName: form.lastName,
            email: form.email,
            phone: form.phone,
            password: form.password,
          }),
        });
        const data = await response.json();
        // A rejected signup must not swallow the order. The buyer is told, and
        // the message still goes out -- the sale matters more than the account.
        if (!response.ok) {
          setError(`${data?.message || 'Could not create your account.'} Your order details have still been sent.`);
        }
      }
      recordWhatsappLead();
      enquiry.onWhatsAppClick('cart', orderCode ? {
        code: orderCode,
        items: cart.lines.map((line) => ({ sku: line.sku || line.name, name: line.name, size: line.size || null, priceKes: line.priceKes, quantity: line.quantity })),
        value: total,
      } : undefined);
      window.open(enquiry.whatsappHref(buildWhatsappMessage()), '_blank', 'noopener');
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    recordEvent('BEGIN_CHECKOUT');
    try {
      const attribution = readCapturedAttribution();
      const response = await fetch(`${API}/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // The one thing that actually activates tier-aware pricing on the
          // backend: a logged-in reseller's real price only applies once the
          // server can verify who is checking out, not from anything in the
          // form (that would let a guest buy at trade price just by typing a
          // known reseller's email).
          ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
        },
        body: JSON.stringify({
          // Only real, priced variants can be charged -- a custom-size line
          // has no variantId for the backend to look up or reserve stock
          // against, so it never goes into the checkout payload at all.
          lines: cart.payableLines.map((line) => ({ variantId: line.variantId, quantity: line.quantity, ...(line.designToken ? { designToken: line.designToken } : {}) })),
          firstName: form.firstName,
          lastName: form.lastName,
          // Optional: sent only when typed, so a blank box is no email rather than an invalid one.
          email: form.email.trim() || undefined,
          phone: form.phone,
          shippingAddress: deliver ? form.shippingAddress : undefined,
          // A code typed but not applied is sent too, so it is never silently lost.
          voucherCode: voucher?.code ?? (voucherInput.trim() || undefined),
          password: wantAccount && form.password ? form.password : undefined,
          sessionId: getSessionId() ?? undefined,
          gaClientId: gaClientId(),
          referralCode: attribution?.type === 'reseller' ? attribution.code : undefined,
          campaignCode: attribution?.type === 'campaign' ? attribution.code : undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message || 'Could not start checkout.');

      // The cart is cleared on the way out: the order exists server-side now,
      // and coming back to a full basket after paying would invite a double
      // purchase.
      cart.clear();
      window.location.href = data.authorizationUrl;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not start checkout.');
      setSubmitting(false);
    }
  }

  // The cart lives in localStorage, which the server cannot see, so this page
  // is prerendered without knowing whether it is empty. Holding the heading
  // alone until the cart has loaded avoids showing an arriving visitor a
  // checkout form for one frame and then yanking it away -- or, worse, the
  // empty state to someone whose basket is full.
  if (!cart.ready || cart.lines.length === 0) {
    return (
      <EliteLayout active="shop">
        <main className="lp-main-content de-shop">
          <section className="lp-container de-shop-head">
            <h1>Your cart</h1>
          </section>
          <section className="lp-container">
            {cart.ready ? (
              <div className="de-empty">
                <p>Nothing in your cart yet.</p>
                <Link href="/shop" className="lp-button lp-button-primary">Shop Shoes</Link>
              </div>
            ) : null}
          </section>
        </main>
      </EliteLayout>
    );
  }

  return (
    <EliteLayout active="shop">
      <main className="lp-main-content de-shop">
        <section className="lp-container de-shop-head">
          <h1>Your cart</h1>
          <p>{cart.count} item{cart.count === 1 ? '' : 's'}</p>
        </section>

        <section className="lp-container de-checkout">
          <div className="de-cart-lines">
            {cart.lines.map((line) => {
              const price = displayPrice(line.designToken ? null : line.variantId, line.priceKes);
              const isTierPriced = line.variantId ? tierPrices.has(line.variantId) : false;
              return (
                <article key={line.id} className={`de-cart-line${line.isCustomSize ? ' de-cart-line--custom' : ''}`}>
                  <Link href={line.designToken ? `/design/${line.designToken}` : line.path ?? `/shop/${line.productSlug}`} className="de-cart-media">
                    {line.imageUrl ? (
                      <img src={line.imageUrl} alt="" />
                    ) : (
                      <span aria-hidden="true">{line.name.charAt(0)}</span>
                    )}
                  </Link>
                  <div className="de-cart-detail">
                    <h2><Link href={line.designToken ? `/design/${line.designToken}` : line.path ?? `/shop/${line.productSlug}`}>{line.name}</Link></h2>
                    <p className="de-cart-meta">{line.size ? `${line.size} · ` : ''}{line.sku || (line.size ? 'size to be confirmed' : '')}</p>
                    {line.designSummary ? <p className="de-cart-custom-note">Personalised: {line.designSummary}</p> : null}
                    {line.isCustomSize ? (
                      <p className="de-cart-custom-note">
                        Not a listed size -- we&apos;ll confirm availability and price over WhatsApp before this is charged.
                      </p>
                    ) : (
                      <p className="de-cart-unit">
                        {formatKes(price)} each
                        {isTierPriced ? <span className="de-reseller-price"> · your price</span> : null}
                      </p>
                    )}
                  </div>
                  <div className="de-cart-qty">
                    <label>
                      <span className="lp-visually-hidden">Quantity for {line.name}</span>
                      <input
                        type="number"
                        min="1"
                        value={line.quantity}
                        onChange={(event) => cart.setQuantity(line.id, Number(event.target.value))}
                      />
                    </label>
                    <button type="button" onClick={() => cart.remove(line.id)}>Remove</button>
                  </div>
                  <p className="de-cart-total">{formatKes(price * line.quantity)}</p>
                </article>
              );
            })}
          </div>

          <aside className="de-checkout-panel">
            <h2>Checkout</h2>

            <dl className="de-summary">
              <div><dt>Subtotal</dt><dd>{formatKes(subtotal)}</dd></div>
              {voucher && voucherOff > 0 ? <div><dt>Voucher {voucher.code}</dt><dd>-{formatKes(voucherOff)}</dd></div> : null}
              <div>
                <dt>Delivery</dt>
                <dd>{deliver ? 'Arranged after order' : 'Collection'}</dd>
              </div>
              <div className="is-total"><dt>Total</dt><dd>{formatKes(total)}</dd></div>
            </dl>

            {deliver ? (
              <p className="de-summary-note">
                Delivery is not charged here. We will contact you after you order to
                arrange it and confirm the cost separately.
              </p>
            ) : null}

            {cart.hasCustomSizeLine ? (
              <p className="de-summary-note">
                Your cart has a size we don&apos;t list online, so it isn&apos;t included in the total
                above. Use &quot;Order on WhatsApp&quot; below to send the whole cart, including that
                item, and we&apos;ll confirm it with you there.
              </p>
            ) : null}

            {/* Only offered to signed-out visitors, and never as a barrier:
                the form below works either way. */}
            {auth.ready && !auth.customer ? (
              <p className="de-cart-signin">
                Bought from us before?{' '}
                <Link href="/account/login?next=/cart">Sign in</Link> to fill this in automatically.
              </p>
            ) : null}

            <div className="de-voucher">
              {voucher ? (
                <div className="de-voucher-applied">
                  <span><strong>{voucher.code}</strong> applied: {formatKes(voucherOff)} off</span>
                  <button type="button" onClick={() => setVoucher(null)}>Remove</button>
                </div>
              ) : (
                <>
                  <div className="de-voucher-row">
                    <input value={voucherInput} aria-label="Voucher code" placeholder="Voucher code" autoCapitalize="characters" autoComplete="off"
                      onChange={(event) => { setVoucherInput(event.target.value); setVoucherError(null); }}
                      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void applyCode(voucherInput); } }} />
                    <button type="button" disabled={checkingVoucher || !voucherInput.trim()} onClick={() => void applyCode(voucherInput)}>Apply</button>
                  </div>
                  {running ? (
                    <button type="button" className="de-voucher-offer" disabled={checkingVoucher} onClick={() => void applyCode(running.code)}>
                      {running.name}: use {running.code} for {formatKes(running.amountKes)} off
                    </button>
                  ) : null}
                </>
              )}
              {voucherError ? <p className="de-voucher-error" role="alert">{voucherError}</p> : null}
            </div>

            {error ? <p className="de-checkout-error">{error}</p> : null}

            <form className="de-checkout-form" ref={formRef} onSubmit={onSubmit}>
              <label>
                <span>First name</span>
                <input value={form.firstName} required autoComplete="given-name"
                  onChange={(event) => setForm((p) => ({ ...p, firstName: event.target.value }))} />
              </label>
              <label>
                <span>Last name</span>
                <input value={form.lastName} required autoComplete="family-name"
                  onChange={(event) => setForm((p) => ({ ...p, lastName: event.target.value }))} />
              </label>
              <label>
                <span>Phone <small className="de-field-hint">(we will use it to reach you about your order)</small></span>
                <PhoneInput value={form.phone} required autoComplete="tel"
                  onChange={(phone) => setForm((p) => ({ ...p, phone }))} />
              </label>
              <label>
                <span>Email <small className="de-field-hint">(optional, for your receipt)</small></span>
                <input type="email" value={form.email} required={wantAccount} autoComplete="email" inputMode="email"
                  onChange={(event) => setForm((p) => ({ ...p, email: event.target.value }))} />
              </label>

              <label className="de-check">
                <input type="checkbox" checked={deliver}
                  onChange={(event) => setDeliver(event.target.checked)} />
                <span>Deliver to me (otherwise collect at the shop)</span>
              </label>

              {deliver ? (
                <label>
                  <span>Delivery address</span>
                  <textarea rows={2} value={form.shippingAddress} required
                    placeholder="Estate, street, building, and a landmark"
                    onChange={(event) => setForm((p) => ({ ...p, shippingAddress: event.target.value }))} />
                </label>
              ) : null}

              {auth.customer ? null : (
                <label className="de-check">
                  <input type="checkbox" checked={wantAccount}
                    onChange={(event) => setWantAccount(event.target.checked)} />
                  <span>Create an account to track my orders <small className="de-field-hint">(needs an email)</small></span>
                </label>
              )}

              {wantAccount && !auth.customer ? (
                <label>
                  <span>Password</span>
                  <PasswordInput minLength={8} value={form.password} required
                    autoComplete="new-password" placeholder="At least 8 characters"
                    onChange={(event) => setForm((p) => ({ ...p, password: event.target.value }))} />
                </label>
              ) : null}

              {online === false ? (
                <div className="de-offline">
                  <p>Card payment is not available right now. Send this order on WhatsApp and we will hold it for you.</p>
                </div>
              ) : (
                <>
                  <button type="submit" className="lp-button lp-button-primary" disabled={submitting || online === null}>
                    {submitting ? 'Taking you to payment…' : `Pay ${formatKes(total)}`}
                  </button>
                  {/* Right under the button, where the hesitation is: how it is paid, that it is safe, and that no account is needed. */}
                  <p className="de-checkout-secure">
                    Pay by M-Pesa or card, secured by Paystack. No account needed.
                  </p>
                </>
              )}

              <button
                type="button"
                className="lp-button de-whatsapp"
                onClick={onWhatsapp}
                disabled={submitting}
              >
                {online === false ? 'Send order on WhatsApp' : 'Order on WhatsApp instead'}
              </button>

              <p className="de-checkout-note">
                {online === false ? 'We will confirm your order and payment on WhatsApp. ' : ''}
                Collect at Dubai Merchants Mall shop F53, open Monday to Saturday, 08:00 to 20:00, or ask for delivery above.
                {' '}Questions? <a href={enquiry.phoneHref} data-source="cart">Call {enquiry.phone}</a>
              </p>
            </form>
          </aside>
        </section>
      </main>
    </EliteLayout>
  );
}
