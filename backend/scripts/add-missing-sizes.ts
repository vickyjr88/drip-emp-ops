/**
 * Adds each shoe's missing sizes at zero stock, and switches back on sizes inside its range that were switched off,
 * so every size shows on the product page as "Available to Order". See src/catalogue/size-range.ts for the rules.
 *
 *   Dry run (default; reads only, prints the plan):
 *     DATABASE_URL=... npx ts-node --transpile-only scripts/add-missing-sizes.ts [--csv plan.csv]
 *   Plan from an exported CSV instead of a database (see docs/SIZES.md for the export query):
 *     npx ts-node --transpile-only scripts/add-missing-sizes.ts --from-csv sizes.csv
 *   Apply (take a database backup first; the count must equal the plan's "to add + to switch on"):
 *     DATABASE_URL=... npx ts-node --transpile-only scripts/add-missing-sizes.ts --apply --confirm 123
 *
 * Nothing is removed, no stock is created, no price is changed on an existing size, and unclear products are skipped.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PlanProduct, SizePlan, planSizes } from '../src/catalogue/size-range';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

/** From the export in docs/SIZES.md: one row per variant. */
function productsFromCsv(path: string): { products: PlanProduct[]; skus: Set<string> } {
  const byId = new Map<string, PlanProduct>();
  const skus = new Set<string>();
  for (const r of parseCsv(readFileSync(path, 'utf8'))) {
    skus.add(r.sku);
    const p = byId.get(r.id) ?? { id: r.id, slug: r.slug, sku: r.product_sku ?? r.sku.replace(/-EUR\s?\d+$/i, ''), name: r.name, category: r.category || null, isActive: r.product_active === 't', variants: [] };
    p.variants.push({
      id: r.variant_id, sku: r.sku, name: r.vname, size: r.size || null, isActive: r.variant_active === 't', isDropShip: r.isDropShip === 't',
      priceKes: Number(r.priceKes), resellerPriceKes: num(r.resellerPriceKes), wholesalePriceKes: num(r.wholesalePriceKes), costKes: num(r.costKes),
      attributes: r.attrs ? JSON.parse(r.attrs) : null, quantity: Number(r.qty || 0),
    });
    byId.set(r.id, p);
  }
  return { products: [...byId.values()], skus };
}

async function productsFromDb(prisma: PrismaClient) {
  const rows = await prisma.product.findMany({
    where: { line: 'SHOP' },
    select: {
      id: true, slug: true, sku: true, name: true, isActive: true, category: { select: { name: true } },
      variants: {
        select: {
          id: true, sku: true, name: true, attributes: true, isActive: true, isDropShip: true,
          priceKes: true, resellerPriceKes: true, wholesalePriceKes: true, costKes: true, stock: { select: { quantity: true } },
        },
      },
    },
  });
  const skus = new Set((await prisma.productVariant.findMany({ select: { sku: true } })).map((v) => v.sku));
  const products: PlanProduct[] = rows.map((p) => ({
    id: p.id, slug: p.slug, sku: p.sku, name: p.name, category: p.category?.name ?? null, isActive: p.isActive,
    variants: p.variants.map((v) => {
      const attributes = (v.attributes as Record<string, unknown> | null) ?? null;
      const size = attributes && typeof attributes.size === 'string' ? attributes.size : null;
      return {
        id: v.id, sku: v.sku, name: v.name, size, isActive: v.isActive, isDropShip: v.isDropShip,
        priceKes: Number(v.priceKes), resellerPriceKes: num(v.resellerPriceKes), wholesalePriceKes: num(v.wholesalePriceKes),
        costKes: num(v.costKes), attributes, quantity: v.stock.reduce((n, s) => n + s.quantity, 0),
      };
    }),
  }));
  return { products, skus };
}

export function report(plan: SizePlan): string {
  const lines = [
    `Products planned: ${plan.products}. Clear: ${plan.clear.length}. Unclear: ${plan.unclear.length}.`,
    `Sizes to add at zero stock: ${plan.create.length}. Switched-off sizes to switch back on: ${plan.reactivate.length}.`,
    '', '## Clear', '| Product | Category | Range | Add | Switch on |', '|---|---|---|---|---|',
    ...plan.clear.filter((c) => c.add.length || c.reactivate.length).map((c) =>
      `| ${c.product.name} | ${c.product.category ?? ''} | ${c.range.label}${c.note ? ` (${c.note})` : ''} | ${c.add.join(', ') || '-'} | ${c.reactivate.map((v) => v.size?.replace('EUR ', '')).join(', ') || '-'} |`),
    '', '## Unclear (not changed)', '| Product | Category | Sizes on file | Why | Could be |', '|---|---|---|---|---|',
    ...plan.unclear.map((u) => `| ${u.product.name} | ${u.product.category ?? ''} | ${u.sizes.join(', ')} | ${u.reason} | ${u.candidates.join(' / ') || '-'} |`),
  ];
  return lines.join('\n');
}

async function main() {
  const fromCsv = value('--from-csv');
  const prisma = fromCsv ? null : new PrismaClient();
  try {
    const { products, skus } = fromCsv ? productsFromCsv(fromCsv) : await productsFromDb(prisma!);
    const plan = planSizes(products, skus);
    console.log(report(plan));
    const csv = value('--csv');
    if (csv) {
      writeFileSync(csv, ['action,product,sku,size,priceKes', ...plan.create.map((c) => `add,"${products.find((p) => p.id === c.productId)?.name}",${c.sku},${c.name},${c.priceKes}`),
        ...plan.reactivate.map((r) => `switch-on,"${r.productName}",${r.sku},,`)].join('\n'));
    }

    if (!flag('--apply')) { console.log('\nDry run: nothing changed.'); return; }
    if (!prisma) throw new Error('--apply needs a database, not --from-csv.');
    const expected = plan.create.length + plan.reactivate.length;
    if (Number(value('--confirm')) !== expected) {
      throw new Error(`Refusing to apply: pass --confirm ${expected} (sizes to add + to switch on) after reviewing the plan and taking a backup.`);
    }
    await prisma.$transaction(async (tx) => {
      for (const c of plan.create) {
        await tx.productVariant.create({ data: { ...c, attributes: c.attributes as any } });
      }
      if (plan.reactivate.length) {
        await tx.productVariant.updateMany({ where: { id: { in: plan.reactivate.map((r) => r.variantId) } }, data: { isActive: true } });
      }
    }, { timeout: 120_000 });
    console.log(`\nApplied: ${plan.create.length} sizes added at zero stock, ${plan.reactivate.length} switched back on.`);
  } finally {
    await prisma?.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => { console.error(error.message ?? error); process.exit(1); });
}
