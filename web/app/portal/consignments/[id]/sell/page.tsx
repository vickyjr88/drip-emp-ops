import SellClient from './sell-client';

type PageProps = { params: Promise<{ id: string }> };

export default async function SellFromPickupPage({ params }: PageProps) {
  const { id } = await params;
  return <SellClient consignmentId={id} />;
}
