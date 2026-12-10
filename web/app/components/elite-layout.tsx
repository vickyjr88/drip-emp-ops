import { CheckoutFloat } from './checkout-float';
import { SiteFooter } from './site-footer';
import { SiteHeader } from './site-header';
import { VoucherBanner } from './voucher-banner';
import { WhatsAppFloat } from './whatsapp-float';

// 'none' is for pages that sit outside the primary nav -- the 404, for
// instance -- so nothing is highlighted rather than an arbitrary tab.
type NavKey = 'search' | 'shop' | 'services' | 'profile' | 'faq' | 'blog' | 'contact' | 'portal' | 'kits' | 'watches' | 'none';


export function EliteLayout({
  active,
  children,
}: {
  active: NavKey;
  children: React.ReactNode;
}) {
  return (
    <div className={`lp-page${active === 'portal' ? ' is-portal' : ''}`}>
      <SiteHeader active={active} />
      {active === 'portal' ? null : <VoucherBanner />}

      {children}

      <SiteFooter />

      <CheckoutFloat />
      <WhatsAppFloat />

    </div>
  );
}
